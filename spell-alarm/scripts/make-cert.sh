#!/bin/sh
# 이 맥 전용 코드 서명 인증서(자체 서명, 10년)를 만들어 로그인 키체인에 넣고 코드 서명용으로 신뢰한다.
# 신뢰 단계에서 맥 암호 창이 뜬다. 공증은 하지 않으므로 다른 맥에서는 여전히 막힌다.
set -eu
NAME="spell-alarm local"
KEYCHAIN="$HOME/Library/Keychains/login.keychain-db"
OPENSSL="${SPELL_OPENSSL:-/usr/bin/openssl}"  # 키체인이 읽는 p12 형식이 맞는 시스템 LibreSSL
# sign-identity.sh 와 같은 기준: 코드 서명용으로 신뢰된 정체성이 있어야 "있음"
if security find-identity -v -p codesigning 2>/dev/null | grep -q "\"$NAME\""; then
  echo "이미 있음: $NAME"
  exit 0
fi
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
# 인증서는 들어갔는데 신뢰 단계를 취소했던 경우: 새로 만들지 않고 신뢰만 다시 건다
if security find-certificate -c "$NAME" -p "$KEYCHAIN" > "$TMP/cert.pem" 2>/dev/null && [ -s "$TMP/cert.pem" ]; then
  security add-trusted-cert -p codeSign -k "$KEYCHAIN" "$TMP/cert.pem"
  echo "신뢰를 다시 걸었음: $NAME"
  exit 0
fi
cat > "$TMP/cert.cnf" <<CNF
[req]
distinguished_name = dn
x509_extensions = ext
prompt = no
[dn]
CN = $NAME
[ext]
basicConstraints = critical,CA:false
keyUsage = critical,digitalSignature
extendedKeyUsage = critical,codeSigning
CNF
PASS=$(LC_ALL=C tr -dc 'A-Za-z0-9' </dev/urandom | head -c 24)
"$OPENSSL" req -x509 -newkey rsa:2048 -nodes -days 3650 -config "$TMP/cert.cnf" -keyout "$TMP/key.pem" -out "$TMP/cert.pem"
"$OPENSSL" pkcs12 -export -inkey "$TMP/key.pem" -in "$TMP/cert.pem" -name "$NAME" -passout "pass:$PASS" -out "$TMP/cert.p12"
security import "$TMP/cert.p12" -k "$KEYCHAIN" -P "$PASS" -T /usr/bin/codesign
security add-trusted-cert -p codeSign -k "$KEYCHAIN" "$TMP/cert.pem"
echo "만듦: $NAME (이제 scripts/package.sh 가 이 인증서로 서명합니다)"
