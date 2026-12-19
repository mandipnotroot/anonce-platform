// SPDX-License-Identifier: AGPL-3.0-only
package server

import (
	"github.com/jackc/pgx/v5"
	"net/http"
)

// consumeIssuanceChallenge is consumeChallenge without any write lock on
// member.accounts. Issuance must not stamp identity rows with a transaction ID
// that is adjacent to anonymous submissions (see docs/architecture.md). Credential
// changes delete every challenge of the account in their own transaction, so the
// single-use challenge row lock orders issuance against an epoch bump.
func consumeIssuanceChallenge(r *http.Request, tx pgx.Tx, x *verified) error {
	if x.Epoch > 0 {
		var epoch int64
		if e := tx.QueryRow(r.Context(), "SELECT epoch FROM member.accounts WHERE id=$1", x.Account).Scan(&epoch); e != nil {
			return e
		}
		if epoch != x.Epoch {
			return problem{401, "session_revoked"}
		}
	}
	return consumeChallengeRows(r, tx, x)
}

func consumeChallenge(r *http.Request, tx pgx.Tx, x *verified) error {
	if x.Epoch > 0 {
		var epoch int64
		if e := tx.QueryRow(r.Context(), "SELECT epoch FROM member.accounts WHERE id=$1 FOR UPDATE", x.Account).Scan(&epoch); e != nil {
			return e
		}
		if epoch != x.Epoch {
			return problem{401, "session_revoked"}
		}
	}
	return consumeChallengeRows(r, tx, x)
}

func consumeChallengeRows(r *http.Request, tx pgx.Tx, x *verified) error {
	if x.Session != nil {
		var valid bool
		if e := tx.QueryRow(r.Context(), "SELECT EXISTS(SELECT 1 FROM member.sessions WHERE id_hash=$1 AND account_id=$2 AND epoch=$3 AND expires_at>now())", x.Session.Hash, x.Account, x.Epoch).Scan(&valid); e != nil {
			return e
		}
		if !valid {
			return problem{401, "session_revoked"}
		}
	}
	tag, e := tx.Exec(r.Context(), "DELETE FROM member.challenges WHERE id=$1 AND NOT used AND expires>=extract(epoch FROM clock_timestamp())::bigint", x.Proof.Challenge)
	if e != nil {
		return e
	}
	if tag.RowsAffected() != 1 {
		return problem{409, "challenge_used"}
	}
	return nil
}
