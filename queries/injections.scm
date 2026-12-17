; The examples of a file's doc comments are Cheby (§13.10.1 of the cheby
; repository). They are parsed as one text, since an example has several lines.
; The fences are part of it, and tell the parser where each example starts.

([
  (doc_fence)
  (doc_code)
] @injection.content
  (#set! injection.language "cheby")
  (#set! injection.combined))
