#!/usr/bin/env bash
# "read tdrpd": the operator runs this from the repo root on Mondays or on request (Spec_Kids_Live Amendment K3); the 24 h grant gate and refusal = skip still apply.
# Reads the TDRPD Rec1 catalog with plain curl, maps youth programs and submits them over the linked Supabase CLI.
# Flag: --from <dir> re-maps a saved failed read (no network, no grant, no database write).
set -euo pipefail
cd "$(dirname "$0")/.."
exec ./node_modules/.bin/tsx ingest/tools/tdrpd-refresh.ts "$@" < /dev/null
