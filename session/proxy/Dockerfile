# The session's only way to the internet: a proxy that passes a few host names and nothing else.
FROM alpine:3.25@sha256:deacde40308b959536d03736c06b3d40e090189155a25fe244ec5c606cf9dc2e
RUN apk add --no-cache tinyproxy && adduser -D -H -u 10002 proxy
COPY tinyproxy.conf allowed-hosts /etc/tinyproxy/
USER 10002
HEALTHCHECK --interval=30s --timeout=5s --start-period=5s CMD ["pidof", "tinyproxy"]
ENTRYPOINT ["tinyproxy", "-d", "-c", "/etc/tinyproxy/tinyproxy.conf"]
