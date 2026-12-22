/**
 * @file Tree-sitter grammar for the Cheby programming language
 * @author xikxp1 <xikxp1@gmail.com>
 *
 * Follows docs/spec/appendix-a-grammar.md of the Cheby repository. The
 * grammar is deliberately more permissive than the spec where the compiler
 * reports a validation error instead of a grammar error (D-424): for
 * example, it accepts camelCase identifiers and trailing commas everywhere.
 *
 * The grammar must reject everything the compiler parser reports as a
 * grammar error (D-424), so line breaks, lexing and keywords are strict:
 *
 * - Line breaks (spec §2.8, D-231) are decided by the external scanner in
 *   src/scanner.c, which mirrors the compiler parser's newline policy. It
 *   tracks the open delimiters, and a line break inside `( )`, `[ ]` or type
 *   `< >` is whitespace. Elsewhere a line break is whitespace before a
 *   leading `|>`, `&&`, `||`, `}` or the end of the file, and after the
 *   tokens that continue a line, which the grammar marks with `cont`. Any
 *   other line break is a `_newline` token, which the grammar accepts only
 *   between items, statements, case arms and interface functions, or one of
 *   the two line breaks of a contract (D-2328, D-2549, D-2584): before a
 *   clause or a refined alias's `where`, `_clause_newline`, and before the
 *   body's `{` after clauses, `_body_newline`. The scanner returns those
 *   only where the grammar accepts them, so a clause, a condition or a body
 *   on the next line is never read as the next item or statement.
 * - Keywords are reserved everywhere (§2.4), and a lone `_` is not an
 *   identifier.
 * - Whitespace is space, tab, CR and LF only (§2.1).
 */

/// <reference types="tree-sitter-cli/dsl" />
// @ts-check

const PREC = {
  as_pattern: 0,
  or_pattern: 1,
  or: 1,
  and: 2,
  compare: 3,
  pipe: 4,
  bit_or: 5,
  bit_xor: 6,
  bit_and: 7,
  shift: 8,
  additive: 9,
  multiplicative: 10,
  unary: 11,
  postfix: 12,
};

/**
 * A token after which a line break continues the line (§2.8 rule 2): `,`,
 * `=`, `=>`, `->`, `<-`, a binary operator, or a `{` that opens a list.
 * The scanner turns such a line break into `_line_continuation`.
 * @param {GrammarSymbols<string>} $
 * @param {RuleOrLiteral} token
 */
const cont = ($, token) => seq(token, optional($._line_continuation));

/**
 * One or more `rule`s separated by `sep`, with an optional trailing `sep`.
 * @param {RuleOrLiteral} sep
 * @param {RuleOrLiteral} rule
 */
const sepBy1 = (sep, rule) => seq(rule, repeat(seq(sep, rule)), optional(sep));

/**
 * One or more `rule`s separated by commas, with an optional trailing comma,
 * inside `( )`, `[ ]` or type `< >`, where line breaks are whitespace.
 * @param {RuleOrLiteral} rule
 */
const commaSep1 = (rule) => sepBy1(",", rule);

/**
 * Zero or more `rule`s, as in `commaSep1`.
 * @param {RuleOrLiteral} rule
 */
const commaSep = (rule) => optional(commaSep1(rule));

/**
 * One or more `rule`s separated by commas, with an optional trailing comma,
 * where line breaks are significant: a line break may follow a comma.
 * @param {GrammarSymbols<string>} $
 * @param {RuleOrLiteral} rule
 */
const lineCommaSep1 = ($, rule) => sepBy1(cont($, ","), rule);

/**
 * A comma-separated list in `{ … }`, possibly empty.
 * @param {GrammarSymbols<string>} $
 * @param {RuleOrLiteral} rule
 */
const braceList = ($, rule) =>
  seq(cont($, "{"), optional(lineCommaSep1($, rule)), "}");

/**
 * One or more `rule`s separated by significant newlines.
 * @param {GrammarSymbols<string>} $
 * @param {RuleOrLiteral} rule
 */
const lines1 = ($, rule) =>
  seq(rule, repeat(seq($._newline, rule)), optional($._newline));

/**
 * A `{ … }` body whose entries are separated by significant newlines.
 * @param {GrammarSymbols<string>} $
 * @param {RuleOrLiteral} rule
 */
const newlineBody = ($, rule) =>
  seq("{", optional($._newline), optional(lines1($, rule)), "}");

/**
 * The binary operators, from the loosest to the tightest (§5.4).
 * @type {[number, RuleOrLiteral][]}
 */
const BINARY_OPERATORS = [
  [PREC.or, "||"],
  [PREC.and, "&&"],
  [PREC.compare, choice("==", "!=", "<", "<=", ">", ">=")],
  [PREC.pipe, "|>"],
  [PREC.bit_or, "|"],
  [PREC.bit_xor, "^"],
  [PREC.bit_and, "&"],
  [PREC.shift, choice("<<", ">>")],
  [PREC.additive, choice("+", "-")],
  [PREC.multiplicative, choice("*", "/", "%")],
];

/**
 * A binary operation whose operands are `left` and `right`.
 * @param {GrammarSymbols<string>} $
 * @param {RuleOrLiteral} left
 * @param {RuleOrLiteral} right
 */
const binary = ($, left, right) =>
  choice(
    ...BINARY_OPERATORS.map(([precedence, operator]) =>
      prec.left(
        precedence,
        seq(
          field("left", left),
          field("operator", operator),
          optional($._line_continuation),
          field("right", right),
        ),
      ),
    ),
  );

/**
 * A prefix operation on `operand`.
 * @param {RuleOrLiteral} operand
 */
const unary = (operand) =>
  prec(
    PREC.unary,
    seq(field("operator", choice("-", "!")), field("operand", operand)),
  );

/**
 * A call of `callee`.
 * @param {GrammarSymbols<string>} $
 * @param {RuleOrLiteral} callee
 */
const call = ($, callee) =>
  prec(
    PREC.postfix,
    seq(field("function", callee), field("arguments", $.arguments)),
  );

/**
 * A field access on `value`.
 * @param {GrammarSymbols<string>} $
 * @param {RuleOrLiteral} value
 */
const fieldAccess = ($, value) =>
  prec(
    PREC.postfix,
    seq(field("value", value), ".", field("field", $.identifier)),
  );

/**
 * The expressions that are neither operations nor postfix forms, except
 * record expressions and blocks, which a `case` subject restricts.
 * @param {GrammarSymbols<string>} $
 */
const atoms = ($) => [
  $.identifier,
  alias($.type_identifier, $.constructor),
  $.path_expression,
  $.integer,
  $.float,
  $.string,
  $.raw_string,
  $.tuple_expression,
  $.parenthesized_expression,
  $.list_expression,
  $.closure,
  $.case_expression,
  $.panic_expression,
  $.todo_expression,
];

/**
 * Type arguments or type parameters: `<` and `>` are delimiters there, in
 * which line breaks are whitespace.
 * @param {GrammarSymbols<string>} $
 * @param {RuleOrLiteral} rule
 */
const angleList = ($, rule) =>
  seq(alias($._type_lt, "<"), commaSep1(rule), alias($._type_gt, ">"));

module.exports = grammar({
  name: "cheby",

  word: ($) => $.identifier,

  // The order must match `enum TokenType` in src/scanner.c.
  externals: ($) => [
    $._newline,
    $.string_content,
    $.raw_string,
    // Never used in the grammar. Tree-sitter marks every symbol as valid
    // during error recovery, so the scanner checks this one to detect that.
    $._error_sentinel,
    $._line_continuation,
    // An extra, valid everywhere, so that tree-sitter calls the scanner
    // before every token. It is also a line break that is whitespace.
    $._hook,
    // Never used in the grammar: a line break or a comment inside an
    // interpolation.
    $._invalid,
    $._type_lt,
    $._type_gt,
    // The scanner lexes every delimiter to track which ones are open.
    "(",
    ")",
    "[",
    "]",
    "{",
    "}",
    // `<-` by longest match, so that `a<-1` is not `a < -1`.
    "<-",
    // The rest of a doc comment's line, after `///` or `//!`: the line that
    // opens an example (§13.10.1) and the lines of its code, both with their
    // line breaks, or any other line.
    $.doc_fence,
    $.doc_code,
    $.doc_text,
    // The line that opens the first example and any later one, where an
    // editor parses examples as Cheby through queries/injections.scm.
    $._first_example,
    $._next_example,
    // A line break before a contract clause, and one before the body's `{`
    // after clauses (D-2584).
    $._clause_newline,
    $._body_newline,
  ],

  extras: ($) => [$._hook, /[ \t\r\n]/, $.comment, $.doc_comment, $.module_doc],

  // The keywords of §2.4, which are never names. Reserved words such as
  // `if` are names to the grammar and rejected by validation (E0007).
  reserved: {
    global: (_) => [
      "as",
      "assert",
      "case",
      "const",
      "decreases",
      "dyn",
      "else",
      "ensures",
      "exposed",
      "fn",
      "guard",
      "import",
      "interface",
      "invariant",
      "let",
      "panic",
      "priv",
      "pub",
      "requires",
      "test",
      "todo",
      "type",
      "use",
      "when",
      "where",
    ],
  },

  inline: ($) => [$._module],

  supertypes: ($) => [$._expression, $._pattern, $._type],

  rules: {
    source_file: ($) =>
      choice(
        seq(optional($._newline), optional(lines1($, $._item))),
        $._examples,
      ),

    // The examples of a file's doc comments, one after the other, each after
    // its fence. An example has items and statements in any order.
    _examples: ($) =>
      seq(
        $._first_example,
        optional($._example),
        repeat(seq($._next_example, optional($._example))),
      ),

    _example: ($) =>
      choice(
        $._newline,
        seq(
          optional($._newline),
          lines1(
            $,
            choice(
              $.import_declaration,
              $.inner_attribute,
              $.attribute,
              $.type_declaration,
              $.type_alias,
              $.const_declaration,
              $.interface_declaration,
              $.test_declaration,
              // A function is a statement too.
              $._statement,
            ),
          ),
        ),
      ),

    // ---------------------------------------------------------------------
    // Items (A.1, A.2)
    // ---------------------------------------------------------------------

    _item: ($) =>
      choice(
        $.import_declaration,
        $.inner_attribute,
        $.attribute,
        $.function_declaration,
        $.type_declaration,
        $.type_alias,
        $.const_declaration,
        $.interface_declaration,
        $.test_declaration,
      ),

    import_declaration: ($) =>
      seq(
        "import",
        field("path", $._module),
        repeat(seq("::", field("path", $._module))),
        optional(seq("::", field("items", $.import_list))),
        optional(seq("as", field("alias", $._module))),
      ),

    import_list: ($) =>
      seq(cont($, "{"), lineCommaSep1($, $.import_item), "}"),

    import_item: ($) =>
      seq(
        field("name", choice($.identifier, $.type_identifier)),
        optional(
          seq("as", field("alias", choice($.identifier, $.type_identifier))),
        ),
      ),

    attribute: ($) =>
      seq(
        "@",
        field("name", $.identifier),
        optional(field("arguments", $.attribute_arguments)),
      ),

    inner_attribute: ($) =>
      seq(
        "@!",
        field("name", $.identifier),
        optional(field("arguments", $.attribute_arguments)),
      ),

    attribute_arguments: ($) =>
      seq("(", commaSep(choice($.identifier, $.string)), ")"),

    visibility_modifier: (_) => choice("pub", "priv"),

    function_declaration: ($) =>
      seq(
        optional($.visibility_modifier),
        "fn",
        field("name", $.identifier),
        optional(field("type_parameters", $.type_parameters)),
        field("parameters", $.parameters),
        optional(seq(cont($, "->"), field("return_type", $._type))),
        optional(
          choice(
            field("body", $.block),
            // A contract (D-2328): each clause on a line of its own, then
            // the body on a line of its own (D-2549).
            seq(
              repeat1(seq($._clause_newline, $._function_clause)),
              optional(seq($._body_newline, field("body", $.block))),
            ),
          ),
        ),
      ),

    _function_clause: ($) =>
      choice($.requires_clause, $.ensures_clause, $.decreases_clause),

    requires_clause: ($) =>
      seq(
        "requires",
        field("condition", $._expression),
        optional(seq("as", field("message", $._expression))),
      ),

    // The pattern binds the result (D-2329).
    ensures_clause: ($) =>
      seq(
        "ensures",
        field("pattern", $._pattern),
        cont($, "=>"),
        field("condition", $._expression),
        optional(seq("as", field("message", $._expression))),
      ),

    // Read only by `cheby verify` (D-2351).
    decreases_clause: ($) =>
      seq("decreases", field("measure", $._expression)),

    // The pattern binds a value of the type (D-2335).
    invariant_clause: ($) =>
      seq(
        "invariant",
        field("pattern", $._pattern),
        cont($, "=>"),
        field("condition", $._expression),
        optional(seq("as", field("message", $._expression))),
      ),

    parameters: ($) => seq("(", commaSep($.parameter), ")"),

    // Closures and local functions take irrefutable patterns (D-242). The
    // grammar accepts them in top-level functions too, and the compiler
    // rejects anything but a plain name there.
    parameter: ($) =>
      seq(
        field("pattern", $._pattern),
        optional(seq(":", field("type", $._type))),
      ),

    type_parameters: ($) => angleList($, $.type_parameter),

    type_parameter: ($) =>
      seq(
        field("name", $.type_identifier),
        optional(seq(":", field("bounds", $.bounds))),
      ),

    bounds: ($) => seq($.named_type, repeat(seq("+", $.named_type))),

    type_declaration: ($) =>
      seq(
        optional($.visibility_modifier),
        optional("exposed"),
        "type",
        field("name", $.type_identifier),
        optional(field("type_parameters", $.type_parameters)),
        optional(
          seq(
            field("body", choice($.variant_list, $.field_list)),
            // The invariant, on the line after the body (D-2335, D-2549).
            optional(
              seq($._clause_newline, field("invariant", $.invariant_clause)),
            ),
          ),
        ),
      ),

    variant_list: ($) => seq(cont($, "{"), lineCommaSep1($, $.variant), "}"),

    variant: ($) =>
      seq(
        field("name", alias($.type_identifier, $.constructor)),
        optional(
          field("fields", choice($.positional_field_list, $.field_list)),
        ),
      ),

    positional_field_list: ($) => seq("(", commaSep($._type), ")"),

    field_list: ($) => braceList($, $.field_declaration),

    field_declaration: ($) =>
      seq(field("name", $.identifier), ":", field("type", $._type)),

    type_alias: ($) =>
      seq(
        optional($.visibility_modifier),
        "type",
        field("name", $.type_identifier),
        optional(field("type_parameters", $.type_parameters)),
        cont($, "="),
        field("type", $._type),
        // A refined alias (D-2521): its condition on the alias's line or
        // at the start of the next (D-2549).
        optional(
          seq(optional($._clause_newline), field("refinement", $.refinement)),
        ),
      ),

    // The pattern binds a value of the aliased type (D-2521).
    refinement: ($) =>
      seq(
        "where",
        field("pattern", $._pattern),
        cont($, "=>"),
        field("condition", $._expression),
        optional(seq("as", field("message", $._expression))),
      ),

    const_declaration: ($) =>
      seq(
        optional($.visibility_modifier),
        "const",
        field("name", $.identifier),
        optional(seq(":", field("type", $._type))),
        cont($, "="),
        field("value", $._expression),
      ),

    interface_declaration: ($) =>
      seq(
        optional($.visibility_modifier),
        "interface",
        field("name", $.type_identifier),
        optional(seq(":", field("bounds", $.bounds))),
        optional(field("body", $.interface_body)),
      ),

    interface_body: ($) => newlineBody($, $.interface_function),

    interface_function: ($) =>
      seq(
        "fn",
        field("name", $.identifier),
        field("parameters", alias($.interface_parameters, $.parameters)),
        optional(seq(cont($, "->"), field("return_type", $._type))),
        // No `decreases`: the function has no body (D-2573).
        repeat(
          seq($._clause_newline, choice($.requires_clause, $.ensures_clause)),
        ),
      ),

    // Each parameter of an interface function is a name and a type (D-2572).
    // They read as a function's parameters, so they share its node names.
    interface_parameters: ($) =>
      seq("(", commaSep(alias($.interface_parameter, $.parameter)), ")"),

    interface_parameter: ($) =>
      seq(field("pattern", $.identifier), ":", field("type", $._type)),

    parameter_types: ($) => seq("(", commaSep($._type), ")"),

    test_declaration: ($) =>
      seq("test", field("name", $.string), field("body", $.block)),

    // ---------------------------------------------------------------------
    // Types (A.3)
    // ---------------------------------------------------------------------

    _type: ($) =>
      choice($.named_type, $.tuple_type, $.function_type, $.dyn_type),

    named_type: ($) =>
      seq(
        optional(seq(field("module", $._module), "::")),
        field("name", $.type_identifier),
        optional(field("arguments", $.type_arguments)),
      ),

    type_arguments: ($) => angleList($, $._type),

    tuple_type: ($) => seq("(", commaSep($._type), ")"),

    function_type: ($) =>
      prec.right(
        seq(
          "fn",
          field("parameters", $.parameter_types),
          optional(seq(cont($, "->"), field("return_type", $._type))),
        ),
      ),

    dyn_type: ($) => seq("dyn", field("interface", $.named_type)),

    // ---------------------------------------------------------------------
    // Blocks and statements (A.4)
    // ---------------------------------------------------------------------

    block: ($) => newlineBody($, $._statement),

    _statement: ($) =>
      choice(
        $.let_statement,
        $.use_statement,
        $.assert_statement,
        $.guard_statement,
        $.let_guard_statement,
        $.function_declaration,
        $._expression,
      ),

    let_statement: ($) =>
      seq(
        "let",
        optional("assert"),
        field("pattern", $._pattern),
        optional(seq(":", field("type", $._type))),
        cont($, "="),
        field("value", $._expression),
        optional(seq("as", field("message", $._expression))),
      ),

    use_statement: ($) =>
      seq(
        "use",
        optional(lineCommaSep1($, $.use_binding)),
        cont($, "<-"),
        field("value", $._expression),
      ),

    use_binding: ($) =>
      seq(
        field("pattern", $._pattern),
        optional(seq(":", field("type", $._type))),
      ),

    assert_statement: ($) =>
      seq(
        "assert",
        field("condition", $._expression),
        optional(seq("as", field("message", $._expression))),
      ),

    guard_statement: ($) =>
      seq(
        "guard",
        field("condition", $._expression),
        "else",
        field("alternative", $.block),
      ),

    let_guard_statement: ($) =>
      seq(
        "let",
        "guard",
        field("pattern", $._pattern),
        optional(seq(":", field("type", $._type))),
        cont($, "="),
        field("value", $._expression),
        "else",
        field("alternative", $.block),
      ),

    // ---------------------------------------------------------------------
    // Expressions (A.5)
    // ---------------------------------------------------------------------

    _expression: ($) =>
      choice(
        $.binary_expression,
        $.unary_expression,
        $.call_expression,
        $.field_expression,
        ...atoms($),
        $.record_expression,
        $.block,
      ),

    binary_expression: ($) => binary($, $._expression, $._expression),

    unary_expression: ($) => unary($._expression),

    call_expression: ($) => call($, $._expression),

    arguments: ($) =>
      seq("(", commaSep(choice($._expression, $.wildcard)), ")"),

    field_expression: ($) => fieldAccess($, $._expression),

    // A `case` subject (spec §5.9.6, A.5). Outside brackets, an UPPER path
    // followed by `{` never starts a record expression, since the `{` opens
    // the arms, and a subject cannot start with `{`, since `case {` is
    // subjectless. The compiler parser threads the same restriction through
    // operands, calls and field accesses. `_subject` is a whole subject,
    // which cannot start with a block; `_subject_rest` is an operand after
    // the subject's first token, which can. The operations alias to the
    // usual node names, so a subject's tree looks like any expression's.
    _subject: ($) =>
      choice(
        alias($._subject_binary_expression, $.binary_expression),
        alias($._subject_unary_expression, $.unary_expression),
        alias($._subject_call_expression, $.call_expression),
        alias($._subject_field_expression, $.field_expression),
        ...atoms($),
      ),

    _subject_rest: ($) =>
      choice(
        alias($._subject_rest_binary_expression, $.binary_expression),
        alias($._subject_unary_expression, $.unary_expression),
        alias($._subject_rest_call_expression, $.call_expression),
        alias($._subject_rest_field_expression, $.field_expression),
        ...atoms($),
        $.block,
      ),

    _subject_binary_expression: ($) => binary($, $._subject, $._subject_rest),

    _subject_rest_binary_expression: ($) =>
      binary($, $._subject_rest, $._subject_rest),

    _subject_unary_expression: ($) => unary($._subject_rest),

    _subject_call_expression: ($) => call($, $._subject),

    _subject_rest_call_expression: ($) => call($, $._subject_rest),

    _subject_field_expression: ($) => fieldAccess($, $._subject),

    _subject_rest_field_expression: ($) => fieldAccess($, $._subject_rest),

    // `io::println`, `board::Won`, `Show::show`, `shape::Shape::area`,
    // `channel::new::<Int>`.
    path_expression: ($) =>
      choice(
        seq(
          field("module", $._module),
          "::",
          field(
            "name",
            choice($.identifier, alias($.type_identifier, $.constructor)),
          ),
          optional($._turbofish),
        ),
        seq(
          optional(seq(field("module", $._module), "::")),
          field("interface", $.type_identifier),
          "::",
          field("name", $.identifier),
          optional($._turbofish),
        ),
        seq(
          field(
            "name",
            choice($.identifier, alias($.type_identifier, $.constructor)),
          ),
          $._turbofish,
        ),
      ),

    _turbofish: ($) => field("type_arguments", $.turbofish),

    // `::` and `<` are two tokens, as in the compiler (§2.6), so `f:: <T>()`
    // is a turbofish too.
    turbofish: ($) => seq("::", angleList($, $._type)),

    // The precedence makes `Name {` a record wherever an unrestricted
    // expression may end before a `case` body, as in `case panic as Name {`,
    // since the compiler parser's `as` message takes any expression.
    record_expression: ($) =>
      prec(
        1,
        seq(
          optional(seq(field("module", $._module), "::")),
          field("name", alias($.type_identifier, $.constructor)),
          braceList($, choice($.field_initializer, $.spread_element)),
        ),
      ),

    // A field path `origin.y` updates a field inside a field. Only a
    // record update takes one, which the compiler checks (D-1638, D-1643).
    field_initializer: ($) =>
      seq(
        choice(field("name", $.identifier), field("path", $.field_path)),
        optional(seq(":", field("value", $._expression))),
      ),

    field_path: ($) => seq($.identifier, repeat1(seq(".", $.identifier))),

    spread_element: ($) => seq("..", $._expression),

    tuple_expression: ($) =>
      seq("(", $._expression, ",", commaSep($._expression), ")"),

    parenthesized_expression: ($) => seq("(", $._expression, ")"),

    list_expression: ($) =>
      seq("[", commaSep(choice($._expression, $.spread_element)), "]"),

    closure: ($) =>
      seq(
        "fn",
        field("parameters", $.parameters),
        optional(seq(cont($, "->"), field("return_type", $._type))),
        field("body", $.block),
      ),

    case_expression: ($) =>
      choice(
        seq(
          "case",
          field("subject", $._subject),
          repeat(seq(cont($, ","), field("subject", $._subject))),
          field("body", $.case_body),
        ),
        seq("case", field("body", $.condition_body)),
      ),

    case_body: ($) => newlineBody($, $.case_arm),

    case_arm: ($) =>
      seq(
        field("pattern", $._pattern),
        repeat(seq(cont($, ","), field("pattern", $._pattern))),
        optional(seq("when", field("guard", $._expression))),
        cont($, "=>"),
        field("value", $._expression),
      ),

    // A case subject cannot start with `{` (spec §5.9.6), so `case {` always
    // starts a subjectless case.
    condition_body: ($) => prec(1, newlineBody($, $.condition_arm)),

    condition_arm: ($) =>
      seq(
        field("condition", choice($._expression, $.wildcard)),
        cont($, "=>"),
        field("value", $._expression),
      ),

    panic_expression: ($) =>
      prec.right(
        seq("panic", optional(seq("as", field("message", $._expression)))),
      ),

    todo_expression: ($) =>
      prec.right(
        seq("todo", optional(seq("as", field("message", $._expression)))),
      ),

    // ---------------------------------------------------------------------
    // Patterns (A.6)
    // ---------------------------------------------------------------------

    _pattern: ($) =>
      choice(
        $.as_pattern,
        $.or_pattern,
        $.wildcard,
        $.identifier,
        $.integer,
        $.float,
        $.negative_literal,
        $.string,
        $.raw_string,
        $.constructor_pattern,
        $.tuple_pattern,
        $.list_pattern,
      ),

    as_pattern: ($) =>
      prec.left(
        PREC.as_pattern,
        seq(field("pattern", $._pattern), "as", field("name", $.identifier)),
      ),

    or_pattern: ($) =>
      prec.left(PREC.or_pattern, seq($._pattern, "|", $._pattern)),

    negative_literal: ($) => seq("-", choice($.integer, $.float)),

    constructor_pattern: ($) =>
      seq(
        optional(seq(field("module", $._module), "::")),
        field("name", alias($.type_identifier, $.constructor)),
        optional(
          choice(
            seq("(", commaSep($._pattern), ")"),
            braceList($, choice($.field_pattern, "..")),
          ),
        ),
      ),

    field_pattern: ($) =>
      seq(
        field("name", $.identifier),
        optional(seq(":", field("pattern", $._pattern))),
      ),

    tuple_pattern: ($) => seq("(", commaSep($._pattern), ")"),

    list_pattern: ($) =>
      seq("[", commaSep(choice($._pattern, $.rest_pattern)), "]"),

    rest_pattern: ($) => seq("..", optional(field("name", $.identifier))),

    wildcard: (_) => "_",

    // ---------------------------------------------------------------------
    // Literals (A.7, A.8)
    // ---------------------------------------------------------------------

    string: ($) =>
      seq(
        '"',
        repeat(choice($.string_content, $.escape_sequence, $.interpolation)),
        '"',
      ),

    escape_sequence: (_) =>
      token(seq("\\", choice(/u\{[0-9a-fA-F]*\}/, /[\s\S]/))),

    interpolation: ($) =>
      seq(
        "{",
        field("name", $.identifier),
        repeat(seq(".", field("field", $.identifier))),
        optional(":?"),
        "}",
      ),

    integer: (_) =>
      token(choice(/0x[0-9a-fA-F_]+/, /0b[01_]+/, /0o[0-7_]+/, /[0-9][0-9_]*/)),

    float: (_) =>
      token(
        choice(
          /[0-9][0-9_]*\.[0-9][0-9_]*([eE][+-]?[0-9][0-9_]*)?/,
          /[0-9][0-9_]*[eE][+-]?[0-9][0-9_]*/,
        ),
      ),

    // ---------------------------------------------------------------------
    // Identifiers and comments (A.9, §2.2)
    // ---------------------------------------------------------------------

    // The spec forbids upper-case letters in LOWER and `_` in UPPER. The
    // grammar accepts both so that misspelled names still highlight
    // (validation reports them, E0006). A lone `_` is the wildcard, never a
    // name.
    identifier: (_) => /[a-z][a-zA-Z0-9_]*|_[a-zA-Z0-9_]+/,

    type_identifier: (_) => /[A-Z][a-zA-Z0-9_]*/,

    _module: ($) => alias($.identifier, $.module),

    // Comment kinds follow the Rust rule (D-428). The three token languages
    // are disjoint, so every comment is resolved by longest match and the
    // equal precedences never decide between them:
    //   comment      "//" at end of line, "//" + a char other than "/" or "!",
    //                or "////..."
    //   doc_comment  "///" at end of line, or "///" + a char other than "/"
    //   module_doc   "//!..." (including "//!!...")
    comment: (_) =>
      token(
        prec(
          1,
          choice(
            "//",
            seq("//", /[^/!\n]/, /[^\n]*/),
            seq("////", /[^\n]*/),
          ),
        ),
      ),

    //
    // The scanner reads the rest of a doc comment's line. It knows the code
    // blocks, so it tells the lines of an example from the others.
    doc_comment: ($) =>
      seq(token(prec(1, "///")), $._doc_line),

    module_doc: ($) =>
      seq(token(prec(1, "//!")), $._doc_line),

    _doc_line: ($) => choice($.doc_fence, $.doc_code, $.doc_text),
  },
});
