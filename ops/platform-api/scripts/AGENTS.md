# Operations Scripts Agent Guide

Rules for scripts that run Docker against an installation (`backup/`, `release/`). Gates: [gates/AGENTS.md](gates/AGENTS.md).

- **Compose differs by version, without an error.** The script tests use a stub `docker`, so they do not show it. Check a claim about Compose with the real version or its release notes, and keep the source beside it:
  - `!override` replaces a list from 2.24.4 on; 2.24.3 merges both lists (run with both versions). `bk_require_compose` in `backup/lib.sh` holds the minimum.
  - A changed volume `name:` recreates the container from 2.32.0 on; 2.31.0 leaves it on the old volume (run with both versions; [release notes](https://github.com/docker/compose/releases/tag/v2.32.0), docker/compose#12363). Pass `--force-recreate` where the volume can change.
  - When a volume's definition changed, `up` asks whether to recreate the volume, and `yes` on stdin deletes its data (run with 5.8.0). Close stdin (`</dev/null`) on every `up` and `run` you add or change, also in the commands a script prints.
- **A check can change the installation.** `compose run` creates missing volumes, writes `configs` and `secrets` into the mounts and runs `post_start` hooks. Before a check starts a container on installed data, refuse the settings that would write there.
- **One mount or the Compose file alone does not say where the data is.** For MinIO and Postgres also read the command arguments, the environment (`PGDATA`; MinIO's `MINIO_VOLUMES`, `MINIO_ARGS`, `MINIO_ENDPOINTS` and `MINIO_CONFIG`), a config file the command names, mounts below the data path and `volumes_from`. What cannot be read is unknown, not empty: stop before anything is stopped or recreated.
- **Do not print the error of a command that resolves the configuration** (`compose config`, a check's `compose run`), a volume's driver options or a database URL. They can quote a password. Say what failed and print the command that shows it. The message of a failed start of an installed service stays visible.
- **A printed recovery command names the volumes and the bucket the installation uses.** A shell value beats the env file, so the same command in another shell can start on other data. Say that other values given only in the shell (a password, a port) must be given again; do not print them.
