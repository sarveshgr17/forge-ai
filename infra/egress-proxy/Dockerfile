FROM alpine:3.24

RUN apk add --no-cache squid
COPY squid.conf /etc/squid/squid.conf
RUN squid -k parse

USER squid
EXPOSE 3128
# Looks for a socket listening on 3128 (0C38). A connection would add a line to the log.
HEALTHCHECK --interval=2s --timeout=5s --retries=30 CMD grep -q ':0C38 .* 0A ' /proc/net/tcp /proc/net/tcp6
CMD ["squid", "-N", "-f", "/etc/squid/squid.conf"]
