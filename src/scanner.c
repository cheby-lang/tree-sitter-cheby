/*
 * External scanner for tree-sitter-cheby.
 *
 * Line breaks (spec §2.8, D-231, D-426) follow the newline policy of the
 * compiler parser (crates/cheby_syntax/src/parser/input.rs in the cheby
 * repository), so that both parsers reject the same files:
 *
 * - Inside `(`, `[` or a type `<`, a line break is whitespace. The scanner
 *   keeps a stack of the open delimiters for that, serialized with the
 *   tree, which is why it lexes every delimiter itself.
 * - Before `|>`, `&&`, `||`, `}` or the end of the file (looking past blank
 *   lines and comment lines), a line break is whitespace.
 * - After a token that continues the line (`,`, `=`, `=>`, `->`, `<-`, a
 *   binary operator or a `{`), a line break is whitespace too. The grammar
 *   says where that is: it allows LINE_CONTINUATION after exactly those
 *   tokens, and NEWLINE after a `{` that opens a block.
 * - A line break before a contract clause or a refined alias's `where`,
 *   where the grammar accepts one, is a CLAUSE_NEWLINE, and one before a `{`
 *   where the grammar accepts the body after clauses is a BODY_NEWLINE
 *   (D-2328, D-2521, D-2549, D-2584). The compiler
 *   parser looks past the line break at the next token in the same places,
 *   so a clause or a body on the next line is never the next item or
 *   statement.
 * - Every other line break is a NEWLINE token. Where the grammar allows no
 *   NEWLINE, such as between `let x` and `= 1`, it is a syntax error, as in
 *   the compiler.
 *
 * The scanner also lexes:
 *
 * - STRING_CONTENT: literal text inside a "..." string, up to the next `"`,
 *   `\` or `{` (spec §2.5.3). Strings may span lines.
 * - RAW_STRING: r"...", r#"..."#, r##"..."## and so on (spec §2.5.3,
 *   D-130). An unterminated raw string is no token (E0010).
 * - `<-`, by longest match, wherever it appears (§2.6): `a<-1` is not
 *   `a < -1`.
 * - TYPE_LT and TYPE_GT, the `<` and `>` of type arguments and type
 *   parameters, which open and close a delimiter. A `>` that closes type
 *   arguments is one character even in `>>` or `>=` (D-430).
 * - INVALID, a token the grammar never accepts, for a line break or a
 *   comment inside the braces of an interpolation (§2.5.4).
 *
 * - DOC_FENCE, DOC_CODE and DOC_TEXT, the rest of a doc comment's line. The
 *   scanner tracks the fenced code blocks of a run of doc comments.
 *   DOC_FENCE opens a block that `cheby test` runs (§13.10.1 of the cheby
 *   repository), and DOC_CODE is a line in it. Their line breaks are part of
 *   them, since an editor parses these lines as one text to highlight them,
 *   and Cheby needs its line breaks. The scanner then remembers that a line
 *   break is due.
 * - FIRST_EXAMPLE and NEXT_EXAMPLE, the fences in that text. The first one
 *   stands at its very start, which tells it from a file: there the grammar
 *   accepts statements outside a function.
 *
 * HOOK is an extra. Being valid everywhere, it makes tree-sitter call the
 * scanner before every token, so that no line break or delimiter escapes
 * it. The scanner returns it for a line break that is whitespace where line
 * breaks are significant, so that it still lexes a `}` after it.
 */

#include "tree_sitter/alloc.h"
#include "tree_sitter/parser.h"

#include <stdbool.h>
#include <stdint.h>
#include <string.h>

enum TokenType {
  NEWLINE,
  STRING_CONTENT,
  RAW_STRING,
  ERROR_SENTINEL,
  LINE_CONTINUATION,
  HOOK,
  INVALID,
  TYPE_LT,
  TYPE_GT,
  L_PAREN,
  R_PAREN,
  L_BRACK,
  R_BRACK,
  L_BRACE,
  R_BRACE,
  LEFT_ARROW,
  DOC_FENCE,
  DOC_CODE,
  DOC_TEXT,
  FIRST_EXAMPLE,
  NEXT_EXAMPLE,
  CLAUSE_NEWLINE,
  BODY_NEWLINE,
};

/* Where a doc comment's line stands: outside a code block, or in one. A block
 * adds FENCE_EXAMPLE if it is an example, FENCE_TILDE if it is between `~~~`,
 * and the length of its opening fence, which the closing one must reach. */
enum Fence {
  FENCE_NONE = 0,
  FENCE_EXAMPLE = 1,
  FENCE_TILDE = 2,
  FENCE_LENGTH = 4,
};

#define MIN_FENCE_LENGTH 3
#define MAX_FENCE_LENGTH (UINT8_MAX / FENCE_LENGTH)

/* What a delimiter on the stack is. */
enum Delimiter {
  DELIM_PAREN = '(',
  DELIM_BRACK = '[',
  DELIM_TYPE = '<',
  DELIM_BRACE = '{',
  DELIM_INTERPOLATION = '"',
};

/* Deeper nesting than this is counted but not recorded, and treated like a
 * `{`. The limit keeps the serialized state within tree-sitter's buffer. */
#define MAX_DEPTH (TREE_SITTER_SERIALIZATION_BUFFER_SIZE - 3)

typedef struct {
  uint16_t depth;
  /* Delimiters opened beyond MAX_DEPTH and not closed yet. */
  uint8_t overflow;
  /* `enum Fence`. */
  uint8_t fence;
  /* Whether the last token was a DOC_FENCE or a DOC_CODE that took the line
   * break. */
  bool line_break_due;
  char stack[MAX_DEPTH];
} Scanner;

void *tree_sitter_cheby_external_scanner_create(void) {
  return ts_calloc(1, sizeof(Scanner));
}

void tree_sitter_cheby_external_scanner_destroy(void *payload) {
  ts_free(payload);
}

unsigned tree_sitter_cheby_external_scanner_serialize(void *payload,
                                                      char *buffer) {
  Scanner *scanner = payload;
  if (scanner->depth == 0 && scanner->overflow == 0 && scanner->fence == 0 &&
      !scanner->line_break_due) {
    return 0;
  }
  buffer[0] = (char)scanner->overflow;
  buffer[1] = (char)scanner->fence;
  buffer[2] = (char)scanner->line_break_due;
  memcpy(&buffer[3], scanner->stack, scanner->depth);
  return 3 + (unsigned)scanner->depth;
}

void tree_sitter_cheby_external_scanner_deserialize(void *payload,
                                                    const char *buffer,
                                                    unsigned length) {
  Scanner *scanner = payload;
  scanner->depth = 0;
  scanner->overflow = 0;
  scanner->fence = FENCE_NONE;
  scanner->line_break_due = false;
  if (length < 3) {
    return;
  }
  scanner->overflow = (uint8_t)buffer[0];
  scanner->fence = (uint8_t)buffer[1];
  scanner->line_break_due = buffer[2] != 0;
  unsigned depth = length - 3;
  if (depth > MAX_DEPTH) {
    depth = MAX_DEPTH;
  }
  memcpy(scanner->stack, &buffer[3], depth);
  scanner->depth = (uint16_t)depth;
}

static inline void advance(TSLexer *lexer) { lexer->advance(lexer, false); }

static inline void skip(TSLexer *lexer) { lexer->advance(lexer, true); }

/* Whitespace within a line (§2.1): space, tab, and a carriage return, which
 * ends a CRLF line break or is a lone CR (E0002, reported by validation). */
static inline bool is_space(int32_t c) {
  return c == ' ' || c == '\t' || c == '\r';
}

static char top(const Scanner *scanner) {
  if (scanner->overflow > 0 || scanner->depth == 0) {
    return DELIM_BRACE;
  }
  return scanner->stack[scanner->depth - 1];
}

static void push(Scanner *scanner, char delimiter) {
  if (scanner->overflow > 0 || scanner->depth >= MAX_DEPTH) {
    if (scanner->overflow < UINT8_MAX) {
      scanner->overflow++;
    }
    return;
  }
  scanner->stack[scanner->depth++] = delimiter;
}

/* Closes the innermost open delimiter of kind `delimiter`, and with it any
 * delimiters opened inside it that were never closed. A closer that matches
 * nothing open changes nothing. A `}` also closes an interpolation. */
static void pop(Scanner *scanner, char delimiter) {
  if (scanner->overflow > 0) {
    scanner->overflow--;
    return;
  }
  for (unsigned i = scanner->depth; i > 0; i--) {
    char open = scanner->stack[i - 1];
    if (open == delimiter ||
        (delimiter == DELIM_BRACE && open == DELIM_INTERPOLATION)) {
      scanner->depth = (uint16_t)(i - 1);
      return;
    }
  }
}

/* Takes the current character as a token of kind `symbol`. */
static bool accept(TSLexer *lexer, enum TokenType symbol) {
  advance(lexer);
  lexer->mark_end(lexer);
  lexer->result_symbol = (TSSymbol)symbol;
  return true;
}

static bool scan_string_content(TSLexer *lexer) {
  bool has_content = false;
  while (!lexer->eof(lexer)) {
    int32_t c = lexer->lookahead;
    if (c == '"' || c == '\\' || c == '{') {
      break;
    }
    advance(lexer);
    has_content = true;
  }
  if (!has_content) {
    return false;
  }
  lexer->mark_end(lexer);
  lexer->result_symbol = STRING_CONTENT;
  return true;
}

/* Called with the lexer on an `r`. */
static bool scan_raw_string(TSLexer *lexer) {
  advance(lexer);

  unsigned hashes = 0;
  while (lexer->lookahead == '#') {
    advance(lexer);
    hashes++;
  }
  if (lexer->lookahead != '"') {
    // An identifier such as `rest`. The internal lexer takes over.
    return false;
  }
  advance(lexer);

  for (;;) {
    if (lexer->eof(lexer)) {
      // Unterminated (E0010): no token, so the file has a syntax error.
      return false;
    }
    if (lexer->lookahead == '"') {
      advance(lexer);
      unsigned closing = 0;
      while (closing < hashes && lexer->lookahead == '#') {
        advance(lexer);
        closing++;
      }
      if (closing == hashes) {
        break;
      }
    } else {
      advance(lexer);
    }
  }

  lexer->mark_end(lexer);
  lexer->result_symbol = RAW_STRING;
  return true;
}

/* Whether two texts are equal. The scanner calls no function of the C
 * library but memcpy: an editor such as Zed loads the grammar as a Wasm
 * module, which may import only a few of them. */
static bool same_text(const char *a, const char *b) {
  while (*a != '\0' && *a == *b) {
    a++;
    b++;
  }
  return *a == *b;
}

/* Whether the lexer is at a keyword that starts a contract clause (§4.2.2,
 * §4.3.5) or a refined alias's condition (§4.4.1): `requires`, `ensures`,
 * `decreases`, `invariant` or `where`, with no letter, digit or `_` after
 * it. Advances the lexer past what it reads. */
static bool at_clause_keyword(TSLexer *lexer) {
  static const char *const words[] = {"requires", "ensures", "decreases",
                                      "invariant", "where"};
  char word[12] = {0};
  unsigned length = 0;
  for (;;) {
    int32_t c = lexer->lookahead;
    bool letter = (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') ||
                  (c >= '0' && c <= '9') || c == '_';
    if (!letter) {
      break;
    }
    if (length >= sizeof(word) - 1) {
      return false; // longer than every keyword
    }
    word[length++] = (char)c;
    advance(lexer);
  }
  for (unsigned i = 0; i < sizeof(words) / sizeof(words[0]); i++) {
    if (same_text(word, words[i])) {
      return true;
    }
  }
  return false;
}

/* Whether a code block whose info string starts with `word` is an example
 * (§13.10.1): the block has no tag, `cheby` or one of the words that may
 * stand without it. */
static bool is_example(const char *word) {
  static const char *const words[] = {"",             "cheby",        "no_run",
                                      "should_panic", "compile_fail", "ignore"};
  for (unsigned i = 0; i < sizeof(words) / sizeof(words[0]); i++) {
    if (same_text(word, words[i])) {
      return true;
    }
  }
  return false;
}

/* Called after `///` or `//!`: takes the rest of the line. */
static bool scan_doc_line(Scanner *scanner, TSLexer *lexer) {
  while (is_space(lexer->lookahead)) {
    advance(lexer);
  }
  int32_t mark = lexer->lookahead;
  unsigned marks = 0;
  if (mark == '`' || mark == '~') {
    while (lexer->lookahead == mark) {
      advance(lexer);
      marks++;
    }
  }
  while (is_space(lexer->lookahead)) {
    advance(lexer);
  }
  // The first word of the info string; a longer one is none of the words.
  char word[16] = {0};
  unsigned length = 0;
  bool word_has_backtick = false;
  while (!lexer->eof(lexer) && lexer->lookahead != '\n' &&
         lexer->lookahead != ',' && !is_space(lexer->lookahead)) {
    word_has_backtick = word_has_backtick || lexer->lookahead == '`';
    if (length < sizeof(word) - 1) {
      word[length++] =
          lexer->lookahead < 128 ? (char)lexer->lookahead : (char)'?';
    }
    advance(lexer);
  }
  bool marks_again = false;
  while (!lexer->eof(lexer) && lexer->lookahead != '\n') {
    marks_again = marks_again || lexer->lookahead == '`';
    advance(lexer);
  }

  uint8_t tilde = mark == '~' ? FENCE_TILDE : 0;
  if (marks > MAX_FENCE_LENGTH) {
    marks = MAX_FENCE_LENGTH;
  }
  enum TokenType symbol = DOC_TEXT;
  if (scanner->fence != FENCE_NONE) {
    if (marks >= scanner->fence / FENCE_LENGTH && length == 0 &&
        (scanner->fence & FENCE_TILDE) == tilde) {
      scanner->fence = FENCE_NONE;
    } else if ((scanner->fence & FENCE_EXAMPLE) != 0) {
      symbol = DOC_CODE;
    }
  } else if (marks >= MIN_FENCE_LENGTH && !(mark == '`' && marks_again) &&
             !word_has_backtick) {
    scanner->fence = (uint8_t)(marks * FENCE_LENGTH + tilde);
    if (is_example(word)) {
      scanner->fence |= FENCE_EXAMPLE;
      symbol = DOC_FENCE;
    }
  }
  if (symbol != DOC_TEXT && lexer->lookahead == '\n') {
    advance(lexer);
    scanner->line_break_due = true;
  }
  lexer->mark_end(lexer);
  lexer->result_symbol = (TSSymbol)symbol;
  return true;
}

/* Called with the lexer on '`' or a '~' in the text of examples: takes the
 * line that opens an example. Nothing stays open from the one before. */
static bool scan_example_fence(Scanner *scanner, TSLexer *lexer,
                               enum TokenType symbol) {
  int32_t mark = lexer->lookahead;
  unsigned marks = 0;
  while (lexer->lookahead == mark) {
    advance(lexer);
    marks++;
  }
  if (marks < MIN_FENCE_LENGTH) {
    return false;
  }
  while (!lexer->eof(lexer) && lexer->lookahead != '\n') {
    advance(lexer);
  }
  scanner->depth = 0;
  scanner->overflow = 0;
  lexer->mark_end(lexer);
  lexer->result_symbol = (TSSymbol)symbol;
  return true;
}

/*
 * Called with the lexer on a '\n' where line breaks are significant, or after
 * one that a DOC_FENCE or a DOC_CODE took.
 * Consumes the line break and any blank lines after it, then looks past
 * comment lines at the first token of the next line without including it in
 * the token.
 *
 * If a comment line comes next, the line break is returned as whitespace
 * (HOOK), and the line break after the last comment line decides. Comments
 * are extras, so the parse state is the same there, and the grammar never
 * needs two NEWLINE or LINE_CONTINUATION tokens in a row.
 */
static bool scan_line_break(Scanner *scanner, TSLexer *lexer,
                            const bool *valid_symbols) {
  while (lexer->lookahead == '\n' || is_space(lexer->lookahead)) {
    advance(lexer);
  }
  lexer->mark_end(lexer);

  bool comment_next = false;
  bool doc_next = false;
  for (;;) {
    while (lexer->lookahead == '\n' || is_space(lexer->lookahead)) {
      advance(lexer);
    }
    if (lexer->lookahead != '/') {
      break;
    }
    advance(lexer);
    if (lexer->lookahead != '/') {
      break; // a leading `/` is an operator, not a comment
    }
    // A comment line: skip it and look at the line after.
    advance(lexer);
    if (!comment_next) {
      doc_next = lexer->lookahead == '/' || lexer->lookahead == '!';
    }
    comment_next = true;
    while (!lexer->eof(lexer) && lexer->lookahead != '\n') {
      advance(lexer);
    }
  }

  // A code block ends with the doc comment it is in.
  if (!doc_next) {
    scanner->fence = FENCE_NONE;
  }

  // Whether the line break is whitespace (§2.8 rule 3, D-426). It is then
  // returned as HOOK, an extra, rather than left to the internal lexer, so
  // that the scanner still lexes the `}` that may follow.
  bool whitespace = false;
  int32_t first = lexer->eof(lexer) ? 0 : lexer->lookahead;
  if (lexer->eof(lexer)) {
    whitespace = true; // line breaks before the end of the file
  } else {
    switch (lexer->lookahead) {
    case '}':
      whitespace = true;
      break;
    case '|':
      advance(lexer);
      // a leading `|>` or `||` continues the line
      whitespace = lexer->lookahead == '>' || lexer->lookahead == '|';
      break;
    case '&':
      advance(lexer);
      whitespace = lexer->lookahead == '&'; // a leading `&&`
      break;
    default:
      break;
    }
  }

  if (whitespace || comment_next) {
    lexer->result_symbol = HOOK;
  } else if (valid_symbols[BODY_NEWLINE] && first == '{') {
    lexer->result_symbol = BODY_NEWLINE;
  } else if (valid_symbols[CLAUSE_NEWLINE] && first >= 'a' && first <= 'z' &&
             at_clause_keyword(lexer)) {
    lexer->result_symbol = CLAUSE_NEWLINE;
  } else if (valid_symbols[LINE_CONTINUATION]) {
    lexer->result_symbol = LINE_CONTINUATION;
  } else {
    lexer->result_symbol = NEWLINE;
  }
  return true;
}

bool tree_sitter_cheby_external_scanner_scan(void *payload, TSLexer *lexer,
                                             const bool *valid_symbols) {
  Scanner *scanner = payload;

  // During error recovery every symbol is valid, so the valid symbols say
  // nothing about the context. Delimiters are still tracked.
  bool recovering = valid_symbols[ERROR_SENTINEL];

  if (!recovering && valid_symbols[STRING_CONTENT]) {
    if (lexer->lookahead == '{') {
      push(scanner, DELIM_INTERPOLATION);
      return accept(lexer, L_BRACE);
    }
    return scan_string_content(lexer);
  }

  if (!recovering && valid_symbols[DOC_TEXT]) {
    return scan_doc_line(scanner, lexer);
  }

  bool first_example = !recovering && valid_symbols[FIRST_EXAMPLE] &&
                       lexer->is_at_included_range_start(lexer);

  char delimiter = top(scanner);

  if (scanner->line_break_due) {
    scanner->line_break_due = false;
    if (delimiter == DELIM_BRACE && !recovering) {
      return scan_line_break(scanner, lexer, valid_symbols);
    }
  }

  for (;;) {
    while (is_space(lexer->lookahead)) {
      skip(lexer);
    }
    if (lexer->lookahead != '\n') {
      break;
    }
    if (delimiter == DELIM_INTERPOLATION && !recovering) {
      return accept(lexer, INVALID);
    }
    if (delimiter == DELIM_BRACE && !recovering) {
      return scan_line_break(scanner, lexer, valid_symbols);
    }
    // Inside `(`, `[` or a type `<`, a line break is whitespace.
    skip(lexer);
  }

  switch (lexer->lookahead) {
  case '(':
    push(scanner, DELIM_PAREN);
    return accept(lexer, L_PAREN);
  case ')':
    pop(scanner, DELIM_PAREN);
    return accept(lexer, R_PAREN);
  case '[':
    push(scanner, DELIM_BRACK);
    return accept(lexer, L_BRACK);
  case ']':
    pop(scanner, DELIM_BRACK);
    return accept(lexer, R_BRACK);
  case '{':
    push(scanner, DELIM_BRACE);
    return accept(lexer, L_BRACE);
  case '}':
    pop(scanner, DELIM_BRACE);
    return accept(lexer, R_BRACE);
  case '<':
    advance(lexer);
    if (lexer->lookahead == '-') {
      return accept(lexer, LEFT_ARROW);
    }
    if (!recovering && valid_symbols[TYPE_LT] && lexer->lookahead != '<' &&
        lexer->lookahead != '=') {
      push(scanner, DELIM_TYPE);
      lexer->mark_end(lexer);
      lexer->result_symbol = TYPE_LT;
      return true;
    }
    return false;
  case '>':
    if (!recovering && valid_symbols[TYPE_GT]) {
      pop(scanner, DELIM_TYPE);
      return accept(lexer, TYPE_GT);
    }
    return false;
  case '/':
    if (delimiter == DELIM_INTERPOLATION && !recovering) {
      advance(lexer);
      if (lexer->lookahead == '/') {
        return accept(lexer, INVALID);
      }
    }
    return false;
  case '`':
  case '~':
    if (first_example) {
      return scan_example_fence(scanner, lexer, FIRST_EXAMPLE);
    }
    if (valid_symbols[NEXT_EXAMPLE]) {
      return scan_example_fence(scanner, lexer, NEXT_EXAMPLE);
    }
    return false;
  case 'r':
    if (recovering || valid_symbols[RAW_STRING]) {
      return scan_raw_string(lexer);
    }
    return false;
  default:
    return false;
  }
}
