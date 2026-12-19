// SPDX-License-Identifier: AGPL-3.0-only
package db

import (
	"context"
	"errors"
	"fmt"
	"os"
	"strings"
	"sync"
	"testing"

	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/mandipnotroot/anonce-platform/internal/protocol"
)

func TestSchemaResponseCeiling(t *testing.T) {
	if !strings.Contains(schema, fmt.Sprintf("octet_length(ciphertext) BETWEEN 16 AND %d", protocol.MaxResponseBytes)) {
		t.Fatal("schema ciphertext ceiling differs from protocol")
	}
}

func TestInit(t *testing.T) {
	// DESTRUCTIVE: this explicitly separate disposable database is reset between cases.
	// Provision the same roles as db/init/010-anonce.sh; never use deployment data.
	url := os.Getenv("ANONCE_TEST_INIT_DATABASE_URL")
	if url == "" {
		if os.Getenv("ANONCE_REQUIRE_DATABASE_TESTS") == "1" {
			t.Fatal("ANONCE_REQUIRE_DATABASE_TESTS=1 requires ANONCE_TEST_INIT_DATABASE_URL")
		}
		t.Skip("separate disposable initialization database URL not configured")
	}
	if url == os.Getenv("ANONCE_TEST_DATABASE_URL") || url == os.Getenv("ANONCE_TEST_ANON_DATABASE_URL") {
		t.Fatal("initialization tests require a separate disposable database")
	}
	p, err := pgxpool.New(t.Context(), url)
	if err != nil {
		t.Fatal(err)
	}
	defer p.Close()
	exec := func(sql string) {
		t.Helper()
		if _, err := p.Exec(t.Context(), sql); err != nil {
			t.Fatal(err)
		}
	}
	resetSQL := "DROP SCHEMA IF EXISTS member CASCADE; DROP SCHEMA IF EXISTS anon CASCADE; DROP TABLE IF EXISTS public.anonce_schema_version; DROP TABLE IF EXISTS public.anonce_migrations"
	exec(resetSQL)
	defer func() {
		if _, err := p.Exec(context.Background(), resetSQL); err != nil {
			t.Error(err)
		}
	}()
	t.Run("fresh concurrent and repeat", func(t *testing.T) {
		var wg sync.WaitGroup
		errs := make([]error, 8)
		start := make(chan struct{})
		for i := range errs {
			wg.Go(func() {
				<-start
				errs[i] = Init(t.Context(), p)
			})
		}
		close(start)
		wg.Wait()
		for _, err := range errs {
			if err != nil {
				t.Fatal(err)
			}
		}
		exec("INSERT INTO member.challenges(id,account_id,action,epoch,payload_hash,nonce,expires) VALUES('c','a','test',1,''::bytea,''::bytea,1); INSERT INTO member.invites(id_hash,expires_at) VALUES(''::bytea,now()); INSERT INTO member.settings VALUES('sentinel','value'::bytea)")
		exec("INSERT INTO anon.reviews(id,issuer_key_id,issuer_public,descriptor,descriptor_hash,descriptor_signature,state) VALUES('boundary','issuer','','','','','published')")
		for _, size := range []int{protocol.MaxResponseBytes, protocol.MaxResponseBytes + 1} {
			_, err := p.Exec(t.Context(), "INSERT INTO anon.submissions(review_id,issuer_key_id,token_hash,submission_hash,prepared_message,signature,enc,ciphertext,receipt) VALUES('boundary','issuer',$1,'','','',$2,$3,'{}')", []byte(fmt.Sprint(size)), make([]byte, 32), make([]byte, size))
			if (err == nil) != (size == protocol.MaxResponseBytes) {
				t.Fatalf("database ciphertext boundary %d: %v", size, err)
			}
		}
		var used bool
		var role string
		if err := p.QueryRow(t.Context(), "SELECT used FROM member.challenges WHERE id='c'").Scan(&used); err != nil || used {
			t.Fatalf("challenge default: used=%v error=%v", used, err)
		}
		if err := p.QueryRow(t.Context(), "SELECT role FROM member.invites").Scan(&role); err != nil || role != "respondent" {
			t.Fatalf("invite default: role=%q error=%v", role, err)
		}
		for _, sql := range []string{
			"UPDATE member.challenges SET used=NULL",
			"UPDATE member.invites SET role=NULL",
			"UPDATE member.invites SET role='owner'",
		} {
			if _, err := p.Exec(t.Context(), sql); err == nil {
				t.Fatalf("accepted invalid column value: %s", sql)
			}
		}
		if err := Init(t.Context(), p); err != nil {
			t.Fatal(err)
		}
		var preserved bool
		if err := p.QueryRow(t.Context(), "SELECT (SELECT value='value'::bytea FROM member.settings WHERE name='sentinel') AND (SELECT count(*)=1 AND min(version)=4 FROM public.anonce_schema_version)").Scan(&preserved); err != nil || !preserved {
			t.Fatalf("repeat lost state: %v", err)
		}
	})
	t.Run("identity integrity triggers", func(t *testing.T) {
		exec(resetSQL)
		if err := Init(t.Context(), p); err != nil {
			t.Fatal(err)
		}
		exec(`INSERT INTO member.accounts(id,email,password_public,recovery_public,membership_public,encryption_public,encryption_key_signature,password_kdf,recovery_salt,vault)
 VALUES('acct','a@example.test','\x00','\x00','\x00',decode(repeat('00',32),'hex'),decode(repeat('00',64),'hex'),'{}','s','{}');
 INSERT INTO member.orgs VALUES('org','o');
 INSERT INTO member.memberships VALUES('mem','org','acct','owner','approved',NULL);
 INSERT INTO member.reviews(id,org_id,account_id,membership_id,encrypted_content,issuer_public,issuer_key_id,max_responses) VALUES('rev','org','acct','mem','{}','\x00','k',1)`)
		code := func(sql string) string {
			t.Helper()
			_, err := p.Exec(t.Context(), sql)
			var pe *pgconn.PgError
			if !errors.As(err, &pe) {
				return fmt.Sprint(err)
			}
			return pe.Code
		}
		var fks int
		if err := p.QueryRow(t.Context(), "SELECT count(*) FROM pg_constraint WHERE conname IN ('issuances_membership_id_fkey','vault_objects_account_id_fkey')").Scan(&fks); err != nil || fks != 0 {
			t.Fatalf("identity foreign keys present: %d %v", fks, err)
		}
		for _, tc := range []struct{ name, sql, want string }{
			{"vault missing account", "INSERT INTO member.vault_objects VALUES('ghost','o',1,'{}')", "23503"},
			{"vault null account", "INSERT INTO member.vault_objects VALUES(NULL,'o',1,'{}')", "23503"},
			{"issuance missing membership", "INSERT INTO member.issuances VALUES('rev','ghost','r','\\x00','\\x00','{}',1)", "23503"},
			{"vault valid", "INSERT INTO member.vault_objects VALUES('acct','o',1,'{}')", ""},
			{"vault update to missing account", "UPDATE member.vault_objects SET account_id='ghost'", "23503"},
			{"issuance valid", "INSERT INTO member.issuances VALUES('rev','mem','r','\\x00','\\x00','{}',1)", ""},
			{"issuance update to missing membership", "UPDATE member.issuances SET membership_id='ghost'", "23503"},
			{"delete account", "DELETE FROM member.accounts", "23503"},
			{"delete membership", "DELETE FROM member.memberships", "23503"},
			{"truncate accounts", "TRUNCATE member.accounts CASCADE", "23503"},
			{"truncate memberships", "TRUNCATE member.memberships CASCADE", "23503"},
		} {
			if got := code(tc.sql); got != tc.want && !(tc.want == "" && got == "<nil>") {
				t.Errorf("%s: SQLSTATE %q, want %q", tc.name, got, tc.want)
			}
		}
		var nullable string
		if err := p.QueryRow(t.Context(), "SELECT is_nullable FROM information_schema.columns WHERE table_schema='member' AND table_name='vault_objects' AND column_name='account_id'").Scan(&nullable); err != nil || nullable != "NO" {
			t.Fatalf("vault_objects.account_id nullable=%q %v", nullable, err)
		}
		// The checks take no lock on the parents: fresh identity rows that only
		// children without foreign keys point at keep xmax=0. (acct2 is excluded:
		// the membership insert's own account FK locks it.)
		exec(`INSERT INTO member.accounts(id,email,password_public,recovery_public,membership_public,encryption_public,encryption_key_signature,password_kdf,recovery_salt,vault)
 VALUES('acct2','b@example.test','\x00','\x00','\x00',decode(repeat('00',32),'hex'),decode(repeat('00',64),'hex'),'{}','s','{}');
 INSERT INTO member.memberships VALUES('mem2','org','acct2','respondent','approved',NULL);
 INSERT INTO member.vault_objects VALUES('acct2','o',1,'{}');
 INSERT INTO member.accounts(id,email,password_public,recovery_public,membership_public,encryption_public,encryption_key_signature,password_kdf,recovery_salt,vault)
 VALUES('acct3','c@example.test','\\x00','\\x00','\\x00',decode(repeat('00',32),'hex'),decode(repeat('00',64),'hex'),'{}','s','{}');
 INSERT INTO member.vault_objects VALUES('acct3','o',1,'{}');
 INSERT INTO member.issuances VALUES('rev','mem2','r','\x00','\x00','{}',1)`)
		var unlocked bool
		if err := p.QueryRow(t.Context(), "SELECT (SELECT xmax::text::bigint=0 FROM member.accounts WHERE id='acct3') AND (SELECT xmax::text::bigint=0 FROM member.memberships WHERE id='mem2')").Scan(&unlocked); err != nil || !unlocked {
			t.Fatalf("parent rows were locked by child inserts: %v", err)
		}
	})
	for _, tc := range []struct {
		name, setup, want string
	}{
		{"unsupported", "CREATE TABLE public.anonce_schema_version(version integer PRIMARY KEY); INSERT INTO public.anonce_schema_version VALUES(2)", "unsupported schema version"},
		{"multiple versions", "CREATE TABLE public.anonce_schema_version(version integer PRIMARY KEY); INSERT INTO public.anonce_schema_version VALUES(1),(2)", "unsupported schema version"},
		{"unrecognized schema marker", "CREATE TABLE public.anonce_migrations(version text PRIMARY KEY); INSERT INTO public.anonce_migrations VALUES('001_initial.sql')", "recreate the database"},
		{"rollback", "CREATE SCHEMA member; CREATE TABLE member.accounts(sentinel text); INSERT INTO member.accounts VALUES('preserve')", "initialize schema"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			exec(resetSQL)
			exec(tc.setup)
			if err := Init(t.Context(), p); err == nil || !strings.Contains(err.Error(), tc.want) {
				t.Fatalf("expected %q, got %v", tc.want, err)
			}
			var unchanged bool
			query := "SELECT to_regclass('member.settings') IS NULL AND to_regclass('anon.reviews') IS NULL"
			switch tc.name {
			case "unsupported":
				query += " AND (SELECT count(*)=1 AND min(version)=2 FROM public.anonce_schema_version)"
			case "multiple versions":
				query += " AND (SELECT count(*)=2 FROM public.anonce_schema_version)"
			case "unrecognized schema marker":
				query += " AND to_regclass('public.anonce_schema_version') IS NULL AND (SELECT version='001_initial.sql' FROM public.anonce_migrations)"
			case "rollback":
				query += " AND to_regclass('public.anonce_schema_version') IS NULL AND (SELECT sentinel='preserve' FROM member.accounts)"
			}
			if err := p.QueryRow(t.Context(), query).Scan(&unchanged); err != nil || !unchanged {
				t.Fatalf("failed initialization changed database: %v", err)
			}
		})
	}
}
