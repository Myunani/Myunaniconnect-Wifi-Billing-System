#!/usr/bin/env bash
# Kupima AI kutoka kwenye seva:  bash /opt/myunani-billing/deploy/ai-check.sh
# Inaonyesha jibu (namba) na muda wa kila mtoa huduma. Haionyeshi funguo.
set -u
ENV=/etc/myunani-billing.env
get() { sed -n "s/^$1=//p" "$ENV" 2>/dev/null | tail -1; }
G=$(get GEMINI_API_KEY); A=$(get ANTHROPIC_API_KEY); Q=$(get AI2_API_KEY)
body='{"contents":[{"parts":[{"text":"Sema habari kwa neno moja"}]}]}'
echo "== Funguo zilizowekwa: Claude=$([ -n "$A" ] && echo ndiyo || echo hapana)  Gemini=$([ -n "$G" ] && echo "ndiyo (herufi ${#G})" || echo hapana)  Groq=$([ -n "$Q" ] && echo ndiyo || echo hapana)"
if [ -n "$G" ]; then
  for m in gemini-2.5-flash gemini-flash-latest; do
    printf '%-22s ' "Gemini $m:"
    curl -s -o /tmp/ai-check.$$ -w "jibu %{http_code}, sekunde %{time_total}\n" --max-time 60 \
      -H "x-goog-api-key: $G" -H 'content-type: application/json' -d "$body" \
      "https://generativelanguage.googleapis.com/v1beta/models/$m:generateContent" || echo "imeshindwa (muda au mtandao)"
    grep -o '"message": *"[^"]*"' /tmp/ai-check.$$ 2>/dev/null | head -1
  done
  rm -f /tmp/ai-check.$$
fi
echo "== Makosa ya AI ya dakika 30 zilizopita:"
journalctl -u myunani-billing --since "30 min ago" --no-pager 2>/dev/null | grep "\[AI" | tail -8 || true
echo "== Toleo: $(git -C /opt/myunani-billing log --oneline -1 2>/dev/null)"
