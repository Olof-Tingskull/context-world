# Same major version as the "db" service, so pg_dump and the restore test match it.
FROM postgres:17-alpine
RUN apk add --no-cache restic rclone && mkdir /work && chown postgres:postgres /work
COPY --chmod=755 backup.sh /usr/local/bin/backup
USER postgres
ENTRYPOINT ["backup"]
CMD ["loop"]
