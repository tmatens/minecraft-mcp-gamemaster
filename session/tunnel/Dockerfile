# An SSH tunnel to a gateway on another machine. It holds the SSH key, so the session does not.
FROM alpine:3.25@sha256:deacde40308b959536d03736c06b3d40e090189155a25fe244ec5c606cf9dc2e
RUN apk add --no-cache openssh-client-default && adduser -D -u 1000 tunnel
USER 1000
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s \
  CMD ["wget", "-q", "-O", "/dev/null", "http://127.0.0.1:8765/healthz"]
# The host key must be in known_hosts already: an unknown server is refused.
ENTRYPOINT ["sh", "-c", "exec ssh -N -T -i /run/secrets/tunnel_key -o IdentitiesOnly=yes -o BatchMode=yes -o StrictHostKeyChecking=yes -o UserKnownHostsFile=/run/secrets/known_hosts -o ExitOnForwardFailure=yes -o ServerAliveInterval=15 -o ServerAliveCountMax=3 -L 0.0.0.0:8765:127.0.0.1:8765 \"$TUNNEL_TO\""]
