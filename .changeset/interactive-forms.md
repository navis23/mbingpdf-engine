---
"mbingpdf": patch
---

Interactive forms. `TextField`, `Checkbox`, `Radio`, `Select` and `SignatureField` make a PDF the reader fills in on screen and saves: each field has a `name` to read its value back by, a `label` for tooltips and screen readers, and `readOnly` and `required`. Text fields take `lines`, `maxLength` and `comb` (one character per box). Radio buttons with the same name are one group; fields with the same name share a value, so one in a running head is the same field on every page. Fields are drawn by the library, so they look the same in every viewer before they are touched, and they meet PDF/A-2, PDF/A-3 and PDF/UA-1. When a field's font is embedded, the file keeps its Latin characters for typing. `inspect()` gives a field box its name and value. In the core, `page.addField()` adds a field drawn by the caller.
