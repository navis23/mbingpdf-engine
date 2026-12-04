---
"mbingpdf": patch
---

`Text` with both `fit` and `truncate` now shrinks the text to `fit.min` and, if it is still too wide there, cuts it short with "…" inside its box. Before, `fit` won and the text ran over the box. Either property alone works as before.
