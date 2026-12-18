const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

// Minimal DER/ASN.1 encoder for generating a valid self-signed X.509v3 certificate
// using only Node.js built-in crypto (zero external dependencies, works inside pkg EXE/App).

function derLen(len) {
  if (len < 128) return Buffer.from([len]);
  const bytes = [];
  let n = len;
  while (n > 0) {
    bytes.unshift(n & 0xff);
    n >>= 8;
  }
  return Buffer.from([0x80 | bytes.length, ...bytes]);
}

function derTag(tag, content) {
  return Buffer.concat([Buffer.from([tag]), derLen(content.length), content]);
}

function derSeq(...items) {
  return derTag(0x30, Buffer.concat(items));
}

function derSet(...items) {
  return derTag(0x31, Buffer.concat(items));
}

function derInt(bufOrNum) {
  let buf = Buffer.isBuffer(bufOrNum) ? bufOrNum : Buffer.from([bufOrNum]);
  let i = 0;
  while (i < buf.length - 1 && buf[i] === 0) i++;
  buf = buf.slice(i);
  if (buf[0] & 0x80) buf = Buffer.concat([Buffer.from([0x00]), buf]);
  return derTag(0x02, buf);
}

function derOid(oidStr) {
  const parts = oidStr.split('.').map(Number);
  const out = [40 * parts[0] + parts[1]];
  for (let i = 2; i < parts.length; i++) {
    let val = parts[i];
    const enc = [val & 0x7f];
    val >>= 7;
    while (val > 0) {
      enc.unshift((val & 0x7f) | 0x80);
      val >>= 7;
    }
    out.push(...enc);
  }
  return derTag(0x06, Buffer.from(out));
}

function derUtf8(str) {
  return derTag(0x0c, Buffer.from(str, 'utf8'));
}

function derBitString(buf) {
  return derTag(0x03, Buffer.concat([Buffer.from([0x00]), buf]));
}

function derNull() {
  return Buffer.from([0x05, 0x00]);
}

function derUtcTime(date) {
  const pad = (n) => String(n).padStart(2, '0');
  const yy = String(date.getUTCFullYear()).slice(-2);
  const s =
    yy +
    pad(date.getUTCMonth() + 1) +
    pad(date.getUTCDate()) +
    pad(date.getUTCHours()) +
    pad(date.getUTCMinutes()) +
    pad(date.getUTCSeconds()) +
    'Z';
  return derTag(0x17, Buffer.from(s, 'ascii'));
}

function derName(cn) {
  return derSeq(derSet(derSeq(derOid('2.5.4.3'), derUtf8(cn))));
}

function generateSelfSignedCertPem(commonName = 'LabSync LAN') {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', {
    modulusLength: 2048,
  });

  const spkiDer = publicKey.export({ type: 'spki', format: 'der' });
  const keyPem = privateKey.export({ type: 'pkcs8', format: 'pem' });

  const serial = crypto.randomBytes(12);
  serial[0] &= 0x7f;
  if (serial[0] === 0) serial[0] = 1;

  const now = new Date();
  const notBefore = new Date(now.getTime() - 24 * 60 * 60 * 1000);
  const notAfter = new Date(now.getTime() + 825 * 24 * 60 * 60 * 1000);

  const sha256WithRsaOid = derSeq(derOid('1.2.840.113549.1.1.11'), derNull());
  const version = derTag(0xa0, derInt(2)); // v3
  const name = derName(commonName);
  const validity = derSeq(derUtcTime(notBefore), derUtcTime(notAfter));

  const tbsCertificate = derSeq(
    version,
    derInt(serial),
    sha256WithRsaOid,
    name,
    validity,
    name,
    spkiDer
  );

  const signer = crypto.createSign('RSA-SHA256');
  signer.update(tbsCertificate);
  const signature = signer.sign(privateKey);

  const certDer = derSeq(tbsCertificate, sha256WithRsaOid, derBitString(signature));
  const b64 = certDer.toString('base64').match(/.{1,64}/g).join('\n');
  const certPem = `-----BEGIN CERTIFICATE-----\n${b64}\n-----END CERTIFICATE-----\n`;

  return { keyPem, certPem };
}

function ensureHttpsCerts(certsDir) {
  const keyPath = path.join(certsDir, 'key.pem');
  const certPath = path.join(certsDir, 'cert.pem');
  if (fs.existsSync(keyPath) && fs.existsSync(certPath)) {
    return { keyPath, certPath };
  }
  fs.mkdirSync(certsDir, { recursive: true });
  const { keyPem, certPem } = generateSelfSignedCertPem('LabSync LAN');
  fs.writeFileSync(keyPath, keyPem, { mode: 0o600 });
  fs.writeFileSync(certPath, certPem);
  return { keyPath, certPath };
}

module.exports = { ensureHttpsCerts };
