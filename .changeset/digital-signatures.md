---
"mbingpdf": patch
---

Digital signatures (PAdES): render with `signature: { field, reason, location }` to leave room for one, then sign with `signPdf` from the new `mbingpdf/sign` entry. `createSigner` takes an RSA or elliptic-curve key and certificate (PEM, DER or a Web Crypto key); any `{ certificates, sign }` object works too, so a signing service or hardware token can sign. `timestampFrom(url)` adds a trusted time from an RFC 3161 authority. Signed files still meet PDF/A and PDF/UA.
