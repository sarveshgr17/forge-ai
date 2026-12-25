#!/bin/sh
# Fills in the two things that depend on where this runs. Only /tmp is writable.
set -eu
RESOLVER="$(awk '/^nameserver/ { print ($2 ~ /:/) ? "[" $2 "]" : $2; exit }' /etc/resolv.conf)"
export RESOLVER
envsubst '$API_UPSTREAM $RESOLVER' < /etc/nginx/nginx.conf.template > /tmp/nginx.conf
exec nginx -c /tmp/nginx.conf -g 'daemon off;'
