#!/bin/sh
# 서명에 쓸 정체성을 출력한다: 키체인에 자체 서명 인증서(make-cert.sh)가 있으면 그것, 없으면 임시 서명(-).
NAME="spell-alarm local"
if security find-identity -v -p codesigning 2>/dev/null | grep -q "\"$NAME\""; then
  echo "$NAME"
else
  echo "임시 서명: 다시 빌드하면 손쉬운 사용 권한을 다시 켜야 할 수 있음 (scripts/make-cert.sh 로 인증서를 만들면 유지됨)" >&2
  echo -
fi
