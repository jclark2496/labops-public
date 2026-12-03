# Guacamole database bootstrap

`init/01-schema.sql` is the Apache Guacamole PostgreSQL schema for the Compose-pinned 1.5.5 release and retains its Apache License 2.0 header. `scripts/generate-config.py` creates `init/02-bootstrap.sql` locally with a salted SHA-256 broker password hash and the minimum system permissions needed to create per-session connections and users.

The generated bootstrap is mode `0600`, ignored by Git, and must exist before the PostgreSQL volume is initialized. PostgreSQL runs files in `docker-entrypoint-initdb.d` only when the data directory is empty. If credentials are regenerated after first startup, do not delete a populated database volume casually; update the broker account through a reviewed database procedure or initialize a fresh disposable deployment.

The broker is not a general interactive administrator. The API uses it only to create a random connection and random user, grant that user `READ` on that one connection, obtain a scoped token, and delete both records after the configured TTL.
