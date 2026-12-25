#!/bin/sh
# The PostgreSQL image runs this once, when it sets up an empty volume. The app gets a user of its
# own that is no superuser: a superuser could start programs in the database container.
set -eu

psql --set ON_ERROR_STOP=1 --no-psqlrc --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" <<'SQL'
-- Read by psql itself, so that any character is fine and the password is in no command line.
\getenv password POSTGRES_PASSWORD

-- All or nothing: an interruption must not leave a user of the app next to a superuser with its password.
begin;

-- Work inside a household runs as this role, which only sees the rows of that household.
create role wgapp_app nologin;
create role wgapp login bypassrls password :'password';
grant wgapp_app to wgapp;
select format('alter database %I owner to wgapp', current_database()) \gexec
alter schema public owner to wgapp;

-- Without a password, the superuser cannot sign in over the network, only inside this container.
select format('alter role %I password null', current_user) \gexec
commit;
SQL
