<!-- SPDX-License-Identifier: AGPL-3.0-only -->

# Getting started

Use synthetic data only; see [security limitations](https://github.com/mandipnotroot/anonce-platform/blob/main/SECURITY.md#security-limitations).

## Quickstart: disposable local HTTPS

This walkthrough uses Debian/Ubuntu Linux with rootful Docker. Install Docker
Engine with Compose v2 or later, Git, Python 3, curl, and `ca-certificates`; you
also need `sudo`. Go and browser builds run inside the images; no local toolchain is
needed. The database uses PostgreSQL 19. For rootless Docker or other hosts, see
[key permissions](operations.md#server-key) and
[certificate trust](operations.md#trust-local-https).

Run the following from a fresh checkout. Keep existing `.env` files, keys, and
volumes when restarting an existing deployment.

```sh
git clone https://github.com/mandipnotroot/anonce-platform.git
cd anonce-platform
```

1. Create a private `.env` with three separately generated database passwords
   and matching role URLs. This script refuses to overwrite an existing `.env`
   and does not print credentials. Hex passwords need no URL escaping.

   ```sh
   umask 077
   python3 - <<'PYCONFIG'
   from pathlib import Path
   import secrets
   import subprocess

   admin, member, anon = (secrets.token_hex(32) for _ in range(3))
   revision = subprocess.check_output(["git", "rev-parse", "HEAD"], text=True).strip()
   values = {
       "ANONCE_DOMAIN": "anonce.local",
       "ANONCE_SOURCE_URL": f"https://github.com/mandipnotroot/anonce-platform/tree/{revision}",
       "POSTGRES_PASSWORD": admin,
       "ANONCE_MEMBER_DB_PASSWORD": member,
       "ANONCE_ANON_DB_PASSWORD": anon,
       "DATABASE_URL": f"postgres://anonce_member:{member}@db:5432/anonce?sslmode=disable",
       "ANON_DATABASE_URL": f"postgres://anonce_anon:{anon}@db:5432/anonce?sslmode=disable",
       "ANONCE_SERVER_KEY_FILE": "./secrets/server_key",
   }
   lines = []
   for line in Path(".env.example").read_text().splitlines():
       name = line.partition("=")[0]
       lines.append(f"{name}={values[name]}" if name in values else line)
   with Path(".env").open("x") as config:
       config.write("\n".join(lines) + "\n")
   PYCONFIG
   ```

   If you modify the checkout, update `ANONCE_SOURCE_URL` in `.env` to publicly
   accessible complete corresponding source for your deployed code, including
   modifications and build instructions. Do not commit `.env` or keys.

2. Create the server master key: exactly 32 random bytes, encoded as unpadded
   base64url. The command refuses to overwrite an existing key. Give the
   application's runtime UID 65532 exclusive read access:

   ```sh
   mkdir -p secrets
   chmod 700 secrets
   umask 077
   python3 - <<'PYKEY'
   from pathlib import Path
   import secrets

   with Path("secrets/server_key").open("x") as key:
       key.write(secrets.token_urlsafe(32) + "\n")
   PYKEY
   sudo chown 65532:65532 secrets/server_key
   sudo chmod 0400 secrets/server_key
   ```

   Preserve this key with the database; replacing it makes existing server keys
   unreadable. Rootless/user-namespace Docker needs different host UID mapping.

3. Map the hostname to this machine. If `/etc/hosts` already contains
   `anonce.local`, update that entry instead of adding a second one:

   ```sh
   printf '127.0.0.1 anonce.local\n' | sudo tee -a /etc/hosts >/dev/null
   ```

4. Make sure ports 80/443 are free, then validate and start the stack.
   **Compose publishes these ports on all interfaces.** Restrict access with
   your host firewall if this should only be reachable locally.

   ```sh
   docker compose config --quiet
   docker compose up -d --build
   docker compose ps
   ```

   Wait for the database and app to become healthy and Caddy to start. Caddy
   automatically issues the local HTTPS certificate; no TLS configuration edit
   or public domain is needed.

5. Export Caddy's public local root certificate and trust it on this host:

   ```sh
   docker compose cp caddy:/data/caddy/pki/authorities/local/root.crt ./secrets/anonce-local-ca.crt
   sudo install -m 0644 ./secrets/anonce-local-ca.crt /usr/local/share/ca-certificates/anonce-local-ca.crt
   sudo update-ca-certificates
   curl --fail --silent --show-error https://anonce.local/readyz
   ```

   If the root certificate is not present yet, wait for Caddy to finish starting
   and retry the copy. Export only `root.crt`, never `root.key`. These certificates
   are issued by Caddy's local CA, not a publicly trusted CA. Restart the browser;
   if it uses a separate certificate store, import `secrets/anonce-local-ca.crt`
   there as a trusted certificate authority. Trust this CA only for your own
   deployment; a browser warning bypass does not establish trusted HTTPS or the
   secure context needed by browser cryptography.

Open **https://anonce.local** and register. Other devices need a hosts entry
pointing to the Docker host's LAN address and must trust the same Caddy local root certificate;
see [local HTTPS trust](operations.md#trust-local-https).

If a response's delivery is uncertain, select **Check status** in the original
browser, on the response page or under **Responses to finish** on the Overview.
It looks up the receipt and, if needed, resubmits the same saved response. Do
not create a new response just because a network request failed.

Stop without deleting database or certificate volumes:

```sh
docker compose down
```

Restart with `docker compose up -d` from the same directory and Compose project.
Do not use `down -v`. After you finish using local HTTPS, remove its trust:

```sh
sudo rm /usr/local/share/ca-certificates/anonce-local-ca.crt
sudo update-ca-certificates
```

Also remove any browser-specific CA import. For public-domain HTTPS, optional
backups, and other settings, see [operations](operations.md).
