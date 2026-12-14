FROM alpine:3.23
RUN apk add --no-cache clamav-daemon ca-certificates && mkdir -p /var/lib/clamav && chown clamav:clamav /var/lib/clamav
COPY clamd.conf freshclam.conf /etc/clamav/
USER clamav
EXPOSE 3310
CMD ["sh", "-ec", "if ! ls /var/lib/clamav/main.c[lv]d >/dev/null 2>&1; then freshclam --config-file=/etc/clamav/freshclam.conf; fi; exec clamd --config-file=/etc/clamav/clamd.conf"]
