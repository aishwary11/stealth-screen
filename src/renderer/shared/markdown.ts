// Released under MIT license
// Copyright (c) 2009-2010 Dominic Baggott
// Copyright (c) 2009-2010 Ash Berlin
// Copyright (c) 2011 Christoph Dorn <christoph@christophdorn.com> (http://www.christophdorn.com)

/*jshint browser:true, devel:true */

(function (expose: any) {
  /**
   *  class Markdown
   *
   *  Markdown processing in Javascript done right. We have very particular views
   *  on what constitutes 'right' which include:
   *
   *  - produces well-formed HTML (this means that em and strong nesting is
   *    important)
   *
   *  - has an intermediate representation to allow processing of parsed data (We
   *    in fact have two, both as [JsonML]: a markdown tree and an HTML tree).
   *
   *  - is easily extensible to add new dialects without having to rewrite the
   *    entire parsing mechanics
   *
   *  - has a good test suite
   *
   *  This implementation fulfills all of these (except that the test suite could
   *  do with expanding to automatically run all the fixtures from other Markdown
   *  implementations.)
   *
   *  ##### Intermediate Representation
   *
   *  *Note* The tree is JsonML; the node names used are documented inline.
   *
   *  [JsonML]: http://jsonml.org/ "JSON Markup Language"
   **/
  var Markdown: any = (expose.Markdown = function (dialect: any) {
    switch (typeof dialect) {
      case "undefined":
        this.dialect = Markdown.dialects.Gruber;
        break;
      case "object":
        this.dialect = dialect;
        break;
      default:
        if (dialect in Markdown.dialects) {
          this.dialect = Markdown.dialects[dialect];
        } else {
          throw new Error("Unknown Markdown dialect '" + String(dialect) + "'");
        }
        break;
    }
    this.em_state = [];
    this.strong_state = [];
    this.debug_indent = "";
  });

  /**
   *  parse( markdown, [dialect] ) -> JsonML
   *  - markdown (String): markdown string to parse
   *  - dialect (String | Dialect): the dialect to use, defaults to gruber
   *
   *  Parse `markdown` and return a markdown document as a Markdown.JsonML tree.
   **/
  expose.parse = function (source: string, dialect?: any) {
    // dialect will default if undefined
    var md = new Markdown(dialect);
    return md.toTree(source);
  };

  /**
   *  toHTML( markdown, [dialect]  ) -> String
   *  toHTML( md_tree ) -> String
   *  - markdown (String): markdown string to parse
   *  - md_tree (Markdown.JsonML): parsed markdown tree
   *
   *  Take markdown (either as a string or as a JsonML tree) and run it through
   *  [[toHTMLTree]] then turn it into a well-formated HTML fragment.
   **/
  expose.toHTML = function toHTML(source: string | any[], dialect?: any, options?: any) {
    var input = expose.toHTMLTree(source, dialect, options);

    return expose.renderJsonML(input);
  };

  /**
   *  toHTMLTree( markdown, [dialect] ) -> JsonML
   *  toHTMLTree( md_tree ) -> JsonML
   *  - markdown (String): markdown string to parse
   *  - dialect (String | Dialect): the dialect to use, defaults to gruber
   *  - md_tree (Markdown.JsonML): parsed markdown tree
   *
   *  Turn markdown into HTML, represented as a JsonML tree. If a string is given
   *  to this function, it is first parsed into a markdown tree by calling
   *  [[parse]].
   **/
  expose.toHTMLTree = function toHTMLTree(input: string | any[], dialect?: any, options?: any) {
    // convert string input to an MD tree
    if (typeof input === "string") input = this.parse(input, dialect);

    // Now convert the MD tree to an HTML tree

    // remove references from the tree
    var attrs = extract_attr(input),
      refs = {};

    if (attrs && attrs.references) {
      refs = attrs.references;
    }

    var html = convert_tree_to_html(input, refs, options);
    merge_text_nodes(html);
    return html;
  };

  // For Spidermonkey based engines
  function mk_block_toSource(this: any) {
    return (
      "Markdown.mk_block( " +
      (globalThis as any).uneval(this.toString()) +
      ", " +
      (globalThis as any).uneval(this.trailing) +
      ", " +
      (globalThis as any).uneval(this.lineNumber) +
      " )"
    );
  }

  // node
  function mk_block_inspect(this: any) {
    var util = require("util");
    return (
      "Markdown.mk_block( " +
      util.inspect(this.toString()) +
      ", " +
      util.inspect(this.trailing) +
      ", " +
      util.inspect(this.lineNumber) +
      " )"
    );
  }

  var mk_block = (Markdown.mk_block = function (block: string, trail?: string, line?: number) {
    // Be helpful for default case in tests.
    if (arguments.length == 1) trail = "\n\n";

    // A boxed String, so block metadata can hang off it while every string
    // method keeps working; Object(str) is the same wrapper as new String(str).
    var s: any = Object(block);
    s.trailing = trail;
    // To make it clear its not just a string
    s.inspect = mk_block_inspect;
    s.toSource = mk_block_toSource;

    if (line != undefined) s.lineNumber = line;

    return s;
  });

  /** Trim spaces and tabs without a regex (keeps the hot paths linear). */
  function strip_blanks(text: string) {
    var start = 0,
      end = text.length;
    while (start < end && (text[start] === " " || text[start] === "\t")) start++;
    while (end > start && (text[end - 1] === " " || text[end - 1] === "\t")) end--;
    return text.slice(start, end);
  }

  /**
   * Parse a direct `(target "title")` link target at the start of `text`.
   * Returns the characters consumed plus the URL and title, or null when the
   * text is not a direct target. Parens inside the URL are balanced here
   * unless a title pins the end of the target.
   */
  function parse_link_target(md: any, text: string) {
    var m = text.match(/^\s*\(([^"']*)(?:(["'])([^"']*)\2[ \t]*)?\)/);
    if (!m) return null;

    // The URL capture keeps the whitespace the title separator sat on.
    var url = strip_blanks(m[1]);
    var consumed = m[0].length;

    if (url && url[0] == "<" && url[url.length - 1] == ">") url = url.substring(1, url.length - 1);

    if (!m[3]) {
      var open_parens = 1; // One open that isn't in the capture
      for (var len = 0; len < url.length; len++) {
        if (url[len] === "(") open_parens++;
        else if (url[len] === ")" && --open_parens === 0) {
          consumed -= url.length - len;
          url = url.substring(0, len);
        }
      }
    }

    // Process escapes only
    url = md.dialect.inline.__call__.call(md, url, /\\/)[0];
    return { consumed: consumed, url: url, title: m[3] };
  }

  /** Drop the optional closing hashes and the whitespace around them. */
  function strip_atx_decoration(text: string) {
    var i = text.length;
    while (i > 0 && (text[i - 1] === " " || text[i - 1] === "\t")) i--;
    while (i > 0 && text[i - 1] === "#") i--;
    while (i > 0 && (text[i - 1] === " " || text[i - 1] === "\t")) i--;
    return text.slice(0, i);
  }

  function count_lines(str: string) {
    var n = 0,
      i = -1;
    while ((i = str.indexOf("\n", i + 1)) !== -1) n++;
    return n;
  }

  // Internal - split source into rough blocks
  Markdown.prototype.split_blocks = function splitBlocks(
    this: any,
    input: string,
    _startLine?: number,
  ) {
    input = input.replace(/(\r\n|\n|\r)/g, "\n");
    // [\s\S] matches _anything_ (newline or space)
    // [^] is equivalent but doesn't work in IEs.
    // Sticky rather than global: an iteration can always match at
    // `lastIndex` (the lazy body grows to EOF, where `$` matches), so the
    // global flag's forward scan is never used. Stating that keeps the
    // runtime linear and the expression tractable for static analysis.
    var re = /([\s\S]+?)($|\n#|\n(?:(?:\s*\n)+|$))/y,
      blocks = [],
      m;

    var line_no = 1;

    if ((m = /^(\s*\n)/.exec(input)) != null) {
      // skip (but count) leading blank lines
      line_no += count_lines(m[0]);
      re.lastIndex = m[0].length;
    }

    while ((m = re.exec(input)) !== null) {
      if (m[2] == "\n#") {
        m[2] = "\n";
        re.lastIndex--;
      }
      blocks.push(mk_block(m[1], m[2], line_no));
      line_no += count_lines(m[0]);
    }

    return blocks;
  };

  /**
   *  Markdown#processBlock( block, next ) -> undefined | [ JsonML, ... ]
   *  - block (String): the block to process
   *  - next (Array): the following blocks
   *
   * Process `block` and return an array of JsonML nodes representing `block`.
   *
   * It does this by asking each block level function in the dialect to process
   * the block until one can. Succesful handling is indicated by returning an
   * array (with zero or more JsonML nodes), failure by a false value.
   *
   * Blocks handlers are responsible for calling [[Markdown#processInline]]
   * themselves as appropriate.
   *
   * If the blocks were split incorrectly or adjacent blocks need collapsing you
   * can adjust `next` in place using shift/splice etc.
   *
   * If any of this default behaviour is not right for the dialect, you can
   * define a `__call__` method on the dialect that will get invoked to handle
   * the block processing.
   */
  Markdown.prototype.processBlock = function processBlock(this: any, block: any, next: any[]) {
    var cbs = this.dialect.block,
      ord = cbs.__order__;

    if ("__call__" in cbs) {
      return cbs.__call__.call(this, block, next);
    }

    for (var i = 0; i < ord.length; i++) {
      //D:this.debug( "Testing", ord[i] );
      var res = cbs[ord[i]].call(this, block, next);
      if (res) {
        //D:this.debug("  matched");
        if (!isArray(res) || (res.length > 0 && !isArray(res[0])))
          this.debug(ord[i], "didn't return a proper array");
        //D:this.debug( "" );
        return res;
      }
    }

    // Uhoh! no match! Should we throw an error?
    return [];
  };

  Markdown.prototype.processInline = function processInline(this: any, block: any) {
    return this.dialect.inline.__call__.call(this, String(block));
  };

  /**
   *  Markdown#toTree( source ) -> JsonML
   *  - source (String): markdown source to parse
   *
   *  Parse `source` into a JsonML tree representing the markdown document.
   **/
  // custom_tree means set this.tree to `custom_tree` and restore old value on return
  Markdown.prototype.toTree = function toTree(
    this: any,
    source: string | any[],
    custom_root?: any,
  ) {
    var blocks = source instanceof Array ? source : this.split_blocks(source);

    // Make tree a member variable so its easier to mess with in extensions
    var old_tree = this.tree;
    try {
      this.tree = custom_root || this.tree || ["markdown"];

      while (blocks.length) {
        var b = this.processBlock(blocks.shift(), blocks);

        // Reference blocks and the like won't return any content
        if (!b.length) continue;

        this.tree.push.apply(this.tree, b);
      }
      return this.tree;
    } finally {
      if (custom_root) {
        this.tree = old_tree;
      }
    }
  };

  // Noop by default
  Markdown.prototype.debug = function (): void {
    var args = Array.prototype.slice.call(arguments);
    args.unshift(this.debug_indent);
    if (typeof print !== "undefined") (globalThis as any).print.apply(globalThis, args);
    if (typeof console !== "undefined" && typeof console.log !== "undefined")
      console.log.apply(null, args);
  };

  Markdown.prototype.loop_re_over_block = function (
    this: any,
    re: RegExp,
    block: any,
    cb: (this: any, m: RegExpExecArray) => void,
  ) {
    // Dont use /g regexps with this
    var m,
      b = block.valueOf();

    while (b.length && (m = re.exec(b)) != null) {
      b = b.substr(m[0].length);
      cb.call(this, m);
    }
    return b;
  };

  /**
   * Markdown.dialects
   *
   * Namespace of built-in dialects.
   **/
  Markdown.dialects = {};

  /**
   * Markdown.dialects.Gruber
   *
   * The default dialect that follows the rules set out by John Gruber's
   * markdown.pl as closely as possible. Well actually we follow the behaviour of
   * that script which in some places is not exactly what the syntax web page
   * says.
   **/
  Markdown.dialects.Gruber = {
    block: {
      atxHeader: function atxHeader(this: any, block: any, next: any[]) {
        var m = block.match(/^(#{1,6})([^\n]*)\n?/);

        if (!m) return undefined;

        // Leading whitespace, trailing whitespace and the optional closing
        // hashes are decoration, not heading text.
        var headingText = strip_atx_decoration(strip_blanks(m[2]));
        var header = ["header", { level: m[1].length }];
        Array.prototype.push.apply(header, this.processInline(headingText));

        if (m[0].length < block.length)
          next.unshift(mk_block(block.substr(m[0].length), block.trailing, block.lineNumber + 2));

        return [header];
      },

      setextHeader: function setextHeader(this: any, block: any, next: any[]) {
        var m = block.match(/^(.*)\n([-=])\2\2+(?:\n|$)/);

        if (!m) return undefined;

        var level = m[2] === "=" ? 1 : 2;
        var header = ["header", { level: level }, m[1]];

        if (m[0].length < block.length)
          next.unshift(mk_block(block.substr(m[0].length), block.trailing, block.lineNumber + 2));

        return [header];
      },

      code: function code(this: any, block: any, next: any[]) {
        // |    Foo
        // |bar
        // should be a code block followed by a paragraph. Fun
        //
        // There might also be adjacent code block to merge.

        var ret: any[] = [],
          re = /^(?: {0,3}\t| {4})(.*)\n?/;

        // 4 spaces + content
        if (!block.match(re)) return undefined;

        var merging = true;
        while (merging) {
          // Now pull out the rest of the lines
          var b = this.loop_re_over_block(re, block.valueOf(), function (m: RegExpMatchArray) {
            ret.push(m[1]);
          });

          if (b.length) {
            // Case alluded to in first comment. push it back on as a new block
            next.unshift(mk_block(b, block.trailing));
            merging = false;
          } else if (next.length && next[0].match(re)) {
            // The next block is code too: merge it, keeping the blank lines
            // between them (minus two to account for .join).
            ret.push(block.trailing.replace(/[^\n]/g, "").substring(2));
            block = next.shift();
          } else {
            merging = false;
          }
        }

        return [["code_block", ret.join("\n")]];
      },

      horizRule: function horizRule(this: any, block: any, next: any[]) {
        // this needs to find any hr in the block to handle abutting blocks
        var m = block.match(
          /^(?:([\s\S]*?)\n)?[ \t]*([-_*])(?:[ \t]*\2){2,}[ \t]*(?:\n([\s\S]*))?$/,
        );

        if (!m) {
          return undefined;
        }

        var jsonml = [["hr"]];

        // if there's a leading abutting block, process it
        if (m[1]) {
          jsonml.unshift.apply(jsonml, this.processBlock(m[1], []));
        }

        // if there's a trailing abutting block, stick it into next
        if (m[3]) {
          next.unshift(mk_block(m[3]));
        }

        return jsonml;
      },

      // There are two types of lists. Tight and loose. Tight lists have no whitespace
      // between the items (and result in text just in the <li>) and loose lists,
      // which have an empty line between list items, resulting in (one or more)
      // paragraphs inside the <li>.
      //
      // There are all sorts weird edge cases about the original markdown.pl's
      // handling of lists:
      //
      // * Nested lists are supposed to be indented by four chars per level. But
      //   if they aren't, you can get a nested list by indenting by less than
      //   four so long as the indent doesn't match an indent of an existing list
      //   item in the 'nest stack'.
      //
      // * The type of the list (bullet or number) is controlled just by the
      //    first item at the indent. Subsequent changes are ignored unless they
      //    are for nested lists
      //
      lists: (function () {
        // Use a closure to hide a few variables.
        var any_list = "[*+-]|\\d+\\.",
          bullet_list = /[*+-]/,
          // Capture leading indent as it matters for determining nested lists.
          is_list_re = new RegExp("^( {0,3})(" + any_list + ")[ \t]+"),
          indent_re = "(?: {0,3}\\t| {4})";

        // Note: this regexp could be cached per depth if it shows up in profiles.
        // Create a regexp suitable for matching an li for a given stack depth
        function regex_for_depth(depth: number) {
          return new RegExp(
            // m[1] = indent, m[2] = list_type
            "(?:^(" +
              indent_re +
              "{0," +
              depth +
              "} {0,3})(" +
              any_list +
              ")\\s+)|" +
              // m[3] = cont
              "(^" +
              indent_re +
              "{0," +
              (depth - 1) +
              "}[ ]{0,4})",
          );
        }
        function expand_tab(input: string) {
          return input.replace(/ {0,3}\t/g, "    ");
        }

        // Add inline content `inline` to `li`. inline comes from processInline
        // so is an array of content
        function add(li: any[], loose: boolean, inline: any[], nl: string) {
          if (loose) {
            li.push(["para"].concat(inline));
            return;
          }
          // Hmmm, should this be any block level element or just paras?
          var add_to =
            li[li.length - 1] instanceof Array && li[li.length - 1][0] == "para"
              ? li[li.length - 1]
              : li;

          // If there is already some content in this list, add the new line in
          if (nl && li.length > 1) inline.unshift(nl);

          for (var i = 0; i < inline.length; i++) {
            var what = inline[i],
              is_str = typeof what == "string";
            if (is_str && add_to.length > 1 && typeof add_to[add_to.length - 1] == "string") {
              add_to[add_to.length - 1] += what;
            } else {
              add_to.push(what);
            }
          }
        }

        // contained means have an indent greater than the current one. On
        // *every* line in the block
        function get_contained_blocks(depth: number, blocks: any[]) {
          var re = new RegExp("^(" + indent_re + "{" + depth + "}.*?\\n?)*$"),
            replace = new RegExp("^" + indent_re + "{" + depth + "}", "gm"),
            ret = [];

          while (blocks.length > 0) {
            if (re.exec(blocks[0])) {
              var b = blocks.shift(),
                // Now remove that indent
                x = b.replace(replace, "");

              ret.push(mk_block(x, b.trailing, b.lineNumber));
            } else {
              break;
            }
          }
          return ret;
        }

        // passed to stack.forEach to turn list items up the stack into paras
        function paragraphify(s: any, i: number, stack: any[]) {
          var list = s.list;
          var last_li = list[list.length - 1];

          if (last_li[1] instanceof Array && last_li[1][0] == "para") {
            return;
          }
          if (i + 1 == stack.length) {
            // Last stack frame
            // Keep the same array, but replace the contents
            last_li.push(["para"].concat(last_li.splice(1, last_li.length - 1)));
          } else {
            var sublist = last_li.pop();
            last_li.push(["para"].concat(last_li.splice(1, last_li.length - 1)), sublist);
          }
        }

        // The matcher function
        return function (this: any, block: any, next: any[]) {
          var m = block.match(is_list_re);
          if (!m) return undefined;

          function make_list(m: RegExpMatchArray) {
            var list = bullet_list.exec(m[2]) ? ["bulletlist"] : ["numberlist"];

            stack.push({ list: list, indent: m[1] });
            return list;
          }

          var self = this;
          var stack: any[] = [], // Stack of lists for nesting.
            list: any = make_list(m),
            last_li: any,
            loose = false,
            ret: any[] = [stack[0].list];

          /** Find the stack level whose indent matches, dropping deeper levels. */
          function findStackLevel(indent: string) {
            for (var i = 0; i < stack.length; i++) {
              if (stack[i].indent != indent) continue;
              var matchedList = stack[i].list;
              stack.splice(i + 1, stack.length - (i + 1));
              return matchedList;
            }
            return null;
          }

          /**
           * Messy indent: use the level the item "deserves" when that level
           * already exists, else create one (Md.pl goes nuts here).
           */
          function placeAtMessyDepth(lineMatch: any, wantedDepth: number) {
            var deeper = wantedDepth + 1;
            if (deeper <= stack.length) {
              stack.splice(deeper, stack.length - deeper);
              return stack[deeper - 1].list;
            }
            var newList = make_list(lineMatch);
            last_li.push(newList);
            return newList;
          }

          /** Nesting bookkeeping for one list-item marker line. */
          function placeListItem(lineMatch: any) {
            lineMatch[1] = expand_tab(lineMatch[1]);
            var wantedDepth = Math.floor(lineMatch[1].length / 4) + 1;
            if (wantedDepth > stack.length) {
              // Deep enough for a nested list outright
              list = make_list(lineMatch);
              last_li.push(list);
              last_li = list[1] = ["listitem"];
              return;
            }
            // Not deep enough to be strictly a new level. If the indent matches
            // a level in the stack, put it there, else one level deeper than
            // the wanted depth deserves.
            list = findStackLevel(lineMatch[1]) || placeAtMessyDepth(lineMatch, wantedDepth);
            last_li = ["listitem"];
            list.push(last_li);
          }

          /**
           * Consume the current block line by line: place list items, keep the
           * nesting stack in sync, and accumulate the inline text that belongs
           * to the open list item.
           */
          function consumeLines() {
            // Split into lines preserving new lines at end of line
            var lines = block.split(/(?=\n)/);
            // We have to grab all lines for a li and call processInline on them
            // once as there are some inline things that can span lines.
            var li_accumulate = "";
            var nl = "";

            // Loop over the lines in this block looking for tight lists.
            for (var line_no = 0; line_no < lines.length; line_no++) {
              nl = "";
              var l = lines[line_no].replace(/^\n/, function (n: string) {
                nl = n;
                return "";
              });

              var line_re = regex_for_depth(stack.length);
              var lineMatch = l.match(line_re);

              // We have a list item
              if (lineMatch[1] !== undefined) {
                // Process the previous list item, if any
                if (li_accumulate.length) {
                  add(last_li, loose, self.processInline(li_accumulate), nl);
                  // Loose mode will have been dealt with. Reset it
                  loose = false;
                  li_accumulate = "";
                }

                placeListItem(lineMatch);
                nl = "";
              }

              // Add content
              if (l.length > lineMatch[0].length) {
                li_accumulate += nl + l.substr(lineMatch[0].length);
              }
            }
            return { text: li_accumulate, nl: nl };
          }

          // Loop to search over block looking for inner block elements and loose lists
          while (true) {
            var pass = consumeLines();

            if (pass.text.length) {
              add(last_li, loose, self.processInline(pass.text), pass.nl);
            }

            // Look at the next block - we might have a loose list. Or an extra
            // paragraph for the current li
            var contained = get_contained_blocks(stack.length, next);

            // Deal with code blocks or properly nested lists
            if (contained.length > 0) {
              // Make sure all listitems up the stack are paragraphs
              forEach(stack, paragraphify, self);

              last_li.push.apply(last_li, self.toTree(contained, []));
            }

            var next_block = (next[0] && next[0].valueOf()) || "";
            if (!next_block.match(is_list_re) && !next_block.match(/^ /)) break;

            block = next.shift();

            // Check for an HR following a list: features/lists/hr_abutting
            var hr = self.dialect.block.horizRule(block, next);
            if (hr) {
              ret.push.apply(ret, hr);
              break;
            }

            // Make sure all listitems up the stack are paragraphs
            forEach(stack, paragraphify, self);

            loose = true;
          }

          return ret;
        };
      })(),

      blockquote: function blockquote(this: any, block: any, next: any[]) {
        if (!block.match(/^>/m)) return undefined;

        var jsonml: any[] = [];

        // separate out the leading abutting block, if any. I.e. in this case:
        //
        //  a
        //  > b
        //
        if (block[0] != ">") {
          var lines = block.split(/\n/),
            prev = [],
            line_no = block.lineNumber;

          // keep shifting lines until you find a crotchet
          while (lines.length && lines[0][0] != ">") {
            prev.push(lines.shift());
            line_no++;
          }

          var abutting = mk_block(prev.join("\n"), "\n", block.lineNumber);
          jsonml.push.apply(jsonml, this.processBlock(abutting, []));
          // reassemble new block of just block quotes!
          block = mk_block(lines.join("\n"), block.trailing, line_no);
        }

        // if the next block is also a blockquote merge it in
        while (next.length && next[0][0] == ">") {
          var b = next.shift();
          block = mk_block(block + block.trailing + b, b.trailing, block.lineNumber);
        }

        // Strip off the leading "> " and re-process as a block.
        var input = block.replace(/^> ?/gm, ""),
          processedBlock = this.toTree(input, ["blockquote"]),
          attr = extract_attr(processedBlock);

        // If any link references were found get rid of them
        if (attr && attr.references) {
          delete attr.references;
          // And then remove the attribute object if it's empty
          if (isEmpty(attr)) {
            processedBlock.splice(1, 1);
          }
        }

        jsonml.push(processedBlock);
        return jsonml;
      },

      referenceDefn: function referenceDefn(this: any, block: any, next: any[]) {
        var re = /^\s*\[(.*?)\]:\s*(\S+)(?:\s+(?:(['"])(.*?)\3|\((.*?)\)))?\n?/;
        // interesting matches are [ , ref_id, url, , title, title ]

        if (!block.match(re)) return undefined;

        // make an attribute node if it doesn't exist
        if (!extract_attr(this.tree)) {
          this.tree.splice(1, 0, {});
        }

        var attrs = extract_attr(this.tree);

        // make a references hash if it doesn't exist
        if (attrs.references === undefined) {
          attrs.references = {};
        }

        var b = this.loop_re_over_block(re, block, function (m: RegExpMatchArray) {
          if (m[2] && m[2][0] == "<" && m[2][m[2].length - 1] == ">")
            m[2] = m[2].substring(1, m[2].length - 1);

          var ref: any = (attrs.references[m[1].toLowerCase()] = {
            href: m[2],
          });

          if (m[4] !== undefined) ref.title = m[4];
          else if (m[5] !== undefined) ref.title = m[5];
        });

        if (b.length) next.unshift(mk_block(b, block.trailing));

        return [];
      },

      para: function para(this: any, block: any, _next: any[]) {
        // everything's a para!
        return [["para"].concat(this.processInline(block))];
      },
    },
  };

  Markdown.dialects.Gruber.inline = {
    __oneElement__: function oneElement(
      this: any,
      text: string,
      patterns_or_re: any,
      previous_nodes: any[],
    ) {
      var m: any, res: any;

      patterns_or_re = patterns_or_re || this.dialect.inline.__patterns__;
      var re = new RegExp("([\\s\\S]*?)(" + (patterns_or_re.source || patterns_or_re) + ")");

      m = re.exec(text);
      if (!m) {
        // Just boring text
        return [text.length, text];
      } else if (m[1]) {
        // Some un-interesting text matched. Return that first
        return [m[1].length, m[1]];
      }

      if (m[2] in this.dialect.inline) {
        res = this.dialect.inline[m[2]].call(this, text.substr(m.index), m, previous_nodes || []);
      }
      // Default for now to make dev easier. just slurp special and output it.
      res = res || [m[2].length, m[2]];
      return res;
    },

    __call__: function inline(this: any, text: string, patterns?: string) {
      var out: any[] = [],
        res: any;

      function add(x: any) {
        //D:self.debug("  adding output", uneval(x));
        if (typeof x == "string" && typeof out[out.length - 1] == "string")
          out[out.length - 1] += x;
        else out.push(x);
      }

      while (text.length > 0) {
        res = this.dialect.inline.__oneElement__.call(this, text, patterns, out);
        text = text.substr(res.shift());
        forEach(res, add);
      }

      return out;
    },

    // These characters are intersting elsewhere, so have rules for them so that
    // chunks of plain text blocks don't include them
    "]": function () {},
    "}": function () {},

    __escape__: /^\\[\\`\*_{}\[\]()#\+.!\-]/,

    "\\": function escaped(this: any, text: string) {
      // [ length of input processed, node/children to add... ]
      // Only esacape: \ ` * _ { } [ ] ( ) # * + - . !
      if (this.dialect.inline.__escape__.exec(text)) return [2, text.charAt(1)];
      else
        // Not an esacpe
        return [1, "\\"];
    },

    "![": function image(this: any, text: string) {
      // Unlike images, alt text is plain text only. no other elements are
      // allowed in there

      // ![Alt text](/path/to/img.jpg "Optional title")
      //      1          2            3       4         <--- captures
      var m = text.match(/^!\[([^\n\]]*)\][ \t]*\(([^"'\n)]*)(?:(["'])([^"'\n]*)\3[ \t]*)?\)/);

      if (m) {
        // The URL capture keeps the whitespace the title separator sat on.
        m[2] = strip_blanks(m[2]);
        if (m[2] && m[2][0] == "<" && m[2][m[2].length - 1] == ">")
          m[2] = m[2].substring(1, m[2].length - 1);

        m[2] = this.dialect.inline.__call__.call(this, m[2], /\\/)[0];

        var attrs: Record<string, any> = { alt: m[1], href: m[2] || "" };
        if (m[4] !== undefined) attrs.title = m[4];

        return [m[0].length, ["img", attrs]];
      }

      // ![Alt text][id]
      m = text.match(/^!\[(.*?)\][ \t]*\[(.*?)\]/);

      if (m) {
        // We can't check if the reference is known here as it likely wont be
        // found till after. Check it in md tree->hmtl tree conversion
        return [m[0].length, ["img_ref", { alt: m[1], ref: m[2].toLowerCase(), original: m[0] }]];
      }

      // Just consume the '!['
      return [2, "!["];
    },

    "[": function link(this: any, text: string) {
      var orig = String(text);
      // Inline content is possible inside `link text`
      var res = Markdown.DialectHelpers.inline_until_char.call(this, text.substr(1), "]");

      // No closing ']' found. Just consume the [
      if (!res) return [1, "["];

      var consumed = 1 + res[0],
        children = res[1],
        link: any,
        attrs: Record<string, any>,
        m: any;

      // At this point the first [...] has been parsed. See what follows to find
      // out which kind of link we are (reference or direct url)
      text = text.substr(consumed);

      // [link text](/path/to/img.jpg "Optional title")
      var direct = parse_link_target(this, text);
      if (direct) {
        consumed += direct.consumed;

        attrs = { href: direct.url || "" };
        if (direct.title !== undefined) attrs.title = direct.title;

        link = ["link", attrs].concat(children);
        return [consumed, link];
      }

      // [Alt text][id]
      // [Alt text] [id]
      m = text.match(/^\s*\[(.*?)\]/);

      if (m) {
        consumed += m[0].length;

        // [links][] uses links as its reference
        attrs = {
          ref: (m[1] || String(children)).toLowerCase(),
          original: orig.substr(0, consumed),
        };

        link = ["link_ref", attrs].concat(children);

        // We can't check if the reference is known here as it likely wont be
        // found till after. Check it in md tree->hmtl tree conversion.
        // Store the original so that conversion can revert if the ref isn't found.
        return [consumed, link];
      }

      // [id]
      // Only if id is plain (no formatting.)
      if (children.length == 1 && typeof children[0] == "string") {
        attrs = { ref: children[0].toLowerCase(), original: orig.substr(0, consumed) };
        link = ["link_ref", attrs, children[0]];
        return [consumed, link];
      }

      // Just consume the "["
      return [1, "["];
    },

    "<": function autoLink(text: string) {
      var m;

      if (
        (m = text.match(/^<(?:((https?|ftp|mailto):[^>]+)|([^\s@<>]+@[^\s@<>]+\.[a-zA-Z]+))>/)) !=
        null
      ) {
        if (m[3]) {
          return [m[0].length, ["link", { href: "mailto:" + m[3] }, m[3]]];
        } else if (m[2] == "mailto") {
          return [m[0].length, ["link", { href: m[1] }, m[1].substr("mailto:".length)]];
        } else return [m[0].length, ["link", { href: m[1] }, m[1]]];
      }

      return [1, "<"];
    },

    "`": function inlineCode(text: string) {
      // Inline code block. as many backticks as you like to start it
      // Always skip over the opening ticks.
      var m = text.match(/(`+)(([\s\S]*?)\1)/);

      if (m && m[2]) return [m[1].length + m[2].length, ["inlinecode", m[3]]];
      else {
        // No matching end code found: emit the backtick literally.
        return [1, "`"];
      }
    },

    "  \n": function lineBreak(_text: string) {
      return [3, ["linebreak"]];
    },
  };

  // Meta Helper/generator method for em and strong handling
  function strong_em(tag: string, md: string) {
    var state_slot = tag + "_state",
      other_slot = tag == "strong" ? "em_state" : "strong_state";

    class CloseTag {
      len_after: number;
      name: string;
      constructor(len: number) {
        this.len_after = len;
        this.name = "close_" + md;
      }
    }

    return function (this: any, text: string, _orig_match: any) {
      if (this[state_slot][0] == md) {
        // Most recent em is of this type
        //D:this.debug("closing", md);
        this[state_slot].shift();

        // "Consume" everything to go back to the recrusion in the else-block below
        return [text.length, new CloseTag(text.length - md.length)];
      } else {
        // Store a clone of the em/strong states
        var other = this[other_slot].slice(),
          state = this[state_slot].slice();

        this[state_slot].unshift(md);

        //D:this.debug_indent += "  ";

        // Recurse
        var res = this.processInline(text.substr(md.length));
        //D:this.debug_indent = this.debug_indent.substr(2);

        var last = res[res.length - 1];

        //D:this.debug("processInline from", tag + ": ", uneval( res ) );

        this[state_slot].shift();
        if (last instanceof CloseTag) {
          res.pop();
          // We matched! Huzzah.
          var consumed = text.length - last.len_after;
          return [consumed, [tag].concat(res)];
        } else {
          // Restore the state of the other kind. We might have mistakenly closed it.
          this[other_slot] = other;
          this[state_slot] = state;

          // We can't reuse the processed result as it could have wrong parsing contexts in it.
          return [md.length, md];
        }
      }
    }; // End returned function
  }

  Markdown.dialects.Gruber.inline["**"] = strong_em("strong", "**");
  Markdown.dialects.Gruber.inline["__"] = strong_em("strong", "__");
  Markdown.dialects.Gruber.inline["*"] = strong_em("em", "*");
  Markdown.dialects.Gruber.inline["_"] = strong_em("em", "_");

  // Build default order from insertion order.
  Markdown.buildBlockOrder = function (d: any) {
    var ord = [];
    for (var i in d) {
      if (i == "__order__" || i == "__call__") continue;
      ord.push(i);
    }
    d.__order__ = ord;
  };

  // Build patterns for inline matcher
  Markdown.buildInlinePatterns = function (d: any) {
    var patterns: string[] = [];

    for (var i in d) {
      // __foo__ is reserved and not a pattern
      if (i.match(/^__.*__$/)) continue;
      var l = i.replace(/([\\.*+?|()\[\]{}])/g, "\\$1").replace(/\n/, "\\n");
      patterns.push(i.length == 1 ? l : "(?:" + l + ")");
    }

    var patternSource = patterns.join("|");
    d.__patterns__ = patternSource;
    //print("patterns:", uneval( patterns ) );

    var fn = d.__call__;
    d.__call__ = function (text: string, pattern?: string) {
      if (pattern != undefined) {
        return fn.call(this, text, pattern);
      } else {
        return fn.call(this, text, patternSource);
      }
    };
  };

  Markdown.DialectHelpers = {};
  Markdown.DialectHelpers.inline_until_char = function (this: any, text: string, want: string) {
    var consumed = 0,
      nodes: any[] = [];

    while (true) {
      if (text.charAt(consumed) == want) {
        // Found the character we were looking for
        consumed++;
        return [consumed, nodes];
      }

      if (consumed >= text.length) {
        // No closing char found. Abort.
        return null;
      }

      var res = this.dialect.inline.__oneElement__.call(this, text.substr(consumed));
      consumed += res[0];
      // Add any returned nodes.
      nodes.push.apply(nodes, res.slice(1));
    }
  };

  // Helper function to make sub-classing a dialect easier
  Markdown.subclassDialect = function (d: any) {
    var Block: any = function () {};
    Block.prototype = d.block;
    var Inline: any = function () {};
    Inline.prototype = d.inline;

    return { block: new Block(), inline: new Inline() };
  };

  Markdown.buildBlockOrder(Markdown.dialects.Gruber.block);
  Markdown.buildInlinePatterns(Markdown.dialects.Gruber.inline);

  Markdown.dialects.Maruku = Markdown.subclassDialect(Markdown.dialects.Gruber);

  Markdown.dialects.Maruku.processMetaHash = function processMetaHash(meta_string: string) {
    var meta = split_meta_hash(meta_string),
      attr: Record<string, any> = {};

    for (var i = 0; i < meta.length; ++i) {
      // id: #foo
      if (/^#/.test(meta[i])) {
        attr.id = meta[i].substring(1);
      }
      // class: .foo
      else if (/^\./.test(meta[i])) {
        // if class already exists, append the new one
        if (attr["class"]) {
          attr["class"] = attr["class"] + meta[i].replace(/./, " ");
        } else {
          attr["class"] = meta[i].substring(1);
        }
      }
      // attribute: foo=bar
      else if (/\=/.test(meta[i])) {
        var s = meta[i].split(/\=/);
        attr[s[0]] = s[1];
      }
    }

    return attr;
  };

  function split_meta_hash(meta_string: string) {
    var meta = meta_string.split(""),
      parts = [""],
      in_quotes = false;

    while (meta.length) {
      var letter = meta.shift();
      switch (letter) {
        case " ":
          // if we're in a quoted section, keep it
          if (in_quotes) {
            parts[parts.length - 1] += letter;
          }
          // otherwise make a new part
          else {
            parts.push("");
          }
          break;
        case "'":
        case '"':
          // reverse the quotes and move straight on
          in_quotes = !in_quotes;
          break;
        case "\\":
          // shift off the next letter to be used straight away.
          // it was escaped so we'll keep it whatever it is
          letter = meta.shift();
          parts[parts.length - 1] += letter;
          break;
        default:
          parts[parts.length - 1] += letter;
          break;
      }
    }

    return parts;
  }

  Markdown.dialects.Maruku.block.document_meta = function document_meta(block: any, _next: any[]) {
    // we're only interested in the first block
    if (block.lineNumber > 1) return undefined;

    // document_meta blocks consist of one or more lines of `Key: Value\n`
    if (!block.match(/^(?:\w+:.*\n)*\w+:.*$/)) return undefined;

    // make an attribute node if it doesn't exist
    if (!extract_attr(this.tree)) {
      this.tree.splice(1, 0, {});
    }

    var pairs = block.split(/\n/);
    for (var p in pairs) {
      var pairMatch = pairs[p].match(/^(\w+):(.*)$/),
        key = pairMatch[1].toLowerCase(),
        value = pairMatch[2].replace(/^[ \t]*/, "");

      this.tree[1][key] = value;
    }

    // document_meta produces no content!
    return [];
  };

  Markdown.dialects.Maruku.block.block_meta = function block_meta(block: any, _next: any[]) {
    // check if the last line of the block is an meta hash
    var m = block.match(/(^|\n) {0,3}\{:([^\}]*)\}$/);
    if (!m) return undefined;

    // process the meta hash
    var attr = this.dialect.processMetaHash(strip_blanks(m[2]));

    var hash;

    // if we matched ^ then we need to apply meta to the previous block
    if (m[1] === "") {
      var node = this.tree[this.tree.length - 1];
      hash = extract_attr(node);

      // if the node is a string (rather than JsonML), bail
      if (typeof node === "string") return undefined;

      // create the attribute hash if it doesn't exist
      if (!hash) {
        hash = {};
        node.splice(1, 0, hash);
      }

      // add the attributes in
      for (var a in attr) {
        hash[a] = attr[a];
      }

      // return nothing so the meta hash is removed
      return [];
    }

    // pull the meta hash off the block and process what's left
    var b = block.replace(/\n.*$/, ""),
      result = this.processBlock(b, []);

    // get or make the attributes hash
    hash = extract_attr(result[0]);
    if (!hash) {
      hash = {};
      result[0].splice(1, 0, hash);
    }

    // attach the attributes to the block
    for (var a in attr) {
      hash[a] = attr[a];
    }

    return result;
  };

  Markdown.dialects.Maruku.block.definition_list = function definition_list(
    block: any,
    next: any[],
  ) {
    // one or more terms followed by one or more definitions, in a single block
    var tight = /^((?:[^\s:][^\n]*\n)+):\s*(\S[\s\S]*)$/,
      list: any[] = ["dl"],
      i: number,
      m: any;

    // see if we're dealing with a tight or loose block
    m = block.match(tight);
    if (m) {
      // pull subsequent tight DL blocks out of `next`
      var blocks = [block];
      while (next.length && tight.exec(next[0])) {
        blocks.push(next.shift());
      }

      for (var b = 0; b < blocks.length; ++b) {
        var item = blocks[b].match(tight),
          terms = item[1].replace(/\n$/, "").split(/\n/),
          defns = item[2].split(/\n:\s+/);

        // print( uneval( m ) );

        for (i = 0; i < terms.length; ++i) {
          list.push(["dt", terms[i]]);
        }

        for (i = 0; i < defns.length; ++i) {
          // run inline processing over the definition
          list.push(["dd"].concat(this.processInline(defns[i].replace(/(\n)\s+/, "$1"))));
        }
      }
    } else {
      return undefined;
    }

    return [list];
  };

  // splits on unescaped instances of @ch. If @ch is not a character the result
  // can be unpredictable

  // ── Table matching ────────────────────────────────────────────────────
  // The two table expressions this dialect used to carry mixed nested
  // whitespace classes into their repetitions, which made the engine
  // backtrack super-linearly, so the same match languages are walked step by
  // step here instead. The quirks of the originals are kept: whitespace may
  // carry the separator onto a later line, the leading-pipe body absorbs
  // blank lines between rows, and a body gives up its last row until the
  // trailing `(?=\n|$)` holds, the way a greedy `*` backtracks.

  var TABLE_LEADING_HEAD = /^ {0,3}\|(.+)\n/,
    TABLE_PLAIN_HEAD = /^ {0,3}(\S(?:\\.|[^\\|])*\|[^\n\u2028\u2029]*)\n/,
    TABLE_LINE_END = /[\n\r\u2028\u2029]/,
    TABLE_WHITESPACE = /\s/;

  /** Index of the line terminator ending the line that starts at `from`. */
  function table_line_end(text: string, from: number) {
    var i = from;
    while (i < text.length && !TABLE_LINE_END.test(text[i])) i++;
    return i;
  }

  /** `\s*` — skips whitespace, newlines included. */
  function table_skip_space(text: string, from: number) {
    var i = from;
    while (i < text.length && TABLE_WHITESPACE.test(text[i])) i++;
    return i;
  }

  /** ` {0,3}\|` at `pos`: the index after the pipe, or -1 when it misses. */
  function table_leading_pipe(text: string, pos: number) {
    var i = pos;
    while (i < text.length && text[i] === " " && i - pos < 3) i++;
    return text[i] === "|" ? i + 1 : -1;
  }

  /** One character of the `[\-| :]` separator class. */
  function table_separator_char(ch: string) {
    return ch === "-" || ch === "|" || ch === " " || ch === ":";
  }

  /** `\|\s*([\-:]+[\-| :]*)\n` at the line start `pos`. */
  function table_leading_separator(text: string, pos: number) {
    var pipe_end = table_leading_pipe(text, pos);

    if (pipe_end < 0) return null;

    var start = table_skip_space(text, pipe_end),
      i = start;

    if (text[i] !== "-" && text[i] !== ":") return null;

    while (table_separator_char(text[i])) i++;

    return text[i] === "\n" ? { align: text.slice(start, i), end: i + 1 } : null;
  }

  /** ` {0,3}([\-:]+\s*\|[\-| :]*)\n` at the line start `pos`. */
  function table_plain_separator(text: string, pos: number) {
    var i = pos;

    while (i < text.length && text[i] === " " && i - pos < 3) i++;

    var start = i;

    if (text[i] !== "-" && text[i] !== ":") return null;

    while (text[i] === "-" || text[i] === ":") i++;

    i = table_skip_space(text, i);

    if (text[i] !== "|") return null;

    while (table_separator_char(text[i])) i++;

    return text[i] === "\n" ? { align: text.slice(start, i), end: i + 1 } : null;
  }

  /** The trailing `(?=\n|$)` shared by both table expressions. */
  function table_ends_line(text: string, pos: number) {
    return pos >= text.length || text[pos] === "\n";
  }

  /**
   * `rows` holds the position after every body row that matched; the trailing
   * assertion picks the longest run that satisfies it.
   */
  function table_pick_body(text: string, start: number, rows: number[]) {
    for (var n = rows.length - 1; n >= 0; n--) {
      if (table_ends_line(text, rows[n])) {
        return { body: text.slice(start, rows[n]), end: rows[n] };
      }
    }

    return null;
  }

  /** `(?:\s*\|.*(?:\n|$))*` — rows that carry a leading pipe. */
  function table_leading_body(text: string, start: number) {
    var rows = [start],
      at = start;

    for (;;) {
      var pipe = table_skip_space(text, at);

      if (text[pipe] !== "|") break;

      var end = table_line_end(text, pipe + 1);

      if (end < text.length && text[end] !== "\n") break;

      at = end < text.length ? end + 1 : text.length;
      rows.push(at);
    }

    return table_pick_body(text, start, rows);
  }

  /** First unescaped pipe at or after `from`, or -1 when the rest has none. */
  function table_plain_pipe(text: string, from: number) {
    var scan = from;

    while (scan < text.length) {
      var ch = text[scan];

      if (ch === "|") return scan;

      if (ch !== "\\") {
        scan++;
        continue;
      }

      var escaped = text[scan + 1];

      // `\\.` needs one character that is not a line terminator.
      if (escaped === undefined || TABLE_LINE_END.test(escaped)) return -1;

      scan += 2;
    }

    return -1;
  }

  /**
   * `(?:(?:\\.|[^\\|])*\|.*(?:\n|$))*` — rows without a leading pipe, each
   * one running to its first unescaped pipe, which may sit on a later line.
   */
  function table_plain_body(text: string, start: number) {
    var rows = [start],
      at = start;

    for (;;) {
      var pipe = table_plain_pipe(text, at);

      if (pipe < 0) break;

      var end = table_line_end(text, pipe + 1);

      if (end < text.length && text[end] !== "\n") break;

      at = end < text.length ? end + 1 : text.length;
      rows.push(at);
    }

    return table_pick_body(text, start, rows);
  }

  /** Match a table opening `block`, leading-pipe form first. */
  function match_table(block: string) {
    var leading_head = block.match(TABLE_LEADING_HEAD);

    if (leading_head) {
      var leading_separator = table_leading_separator(block, leading_head[0].length);

      if (leading_separator) {
        var leading_body = table_leading_body(block, leading_separator.end);

        if (leading_body) {
          return {
            head: leading_head[1],
            align: leading_separator.align,
            body: leading_body.body,
            leading: true,
          };
        }
      }
    }

    var plain_head = block.match(TABLE_PLAIN_HEAD);

    if (!plain_head) return null;

    var plain_separator = table_plain_separator(block, plain_head[0].length);

    if (!plain_separator) return null;

    var plain_body = table_plain_body(block, plain_separator.end);

    if (!plain_body) return null;

    return {
      head: plain_head[1],
      align: plain_separator.align,
      body: plain_body.body,
      leading: false,
    };
  }

  Markdown.dialects.Maruku.block.table = function table(this: any, block: any, _next: any[]) {
    var _split_on_unescaped = function (s: string, ch: string) {
      ch = ch || "\\s";
      if (ch.match(/^[\\|\[\]{}?*.+^$]$/)) {
        ch = "\\" + ch;
      }
      var res = [],
        r = new RegExp("^((?:\\\\.|[^\\\\" + ch + "])*)" + ch + "(.*)"),
        m;
      while ((m = s.match(r))) {
        res.push(m[1]);
        s = m[2];
      }
      res.push(s);
      return res;
    };

    var table_match = match_table(block),
      i: number;

    if (!table_match) {
      return undefined;
    }

    var head = table_match.head,
      align = table_match.align,
      body = table_match.body;

    if (table_match.leading) {
      // remove leading pipes in contents
      // (header and horizontal rule already have the leading pipe left out)
      body = body
        .split("\n")
        .map(function (line: string) {
          return line.replace(/^[ \t]*\|/, "");
        })
        .join("\n");
    }

    var table: any[] = ["table", ["thead", ["tr"]], ["tbody"]];

    // remove trailing pipes, then split on pipes
    // (no escaped pipes are allowed in horizontal rule)
    var align_cells = align.replace(/\|\s*$/, "").split("|");

    // process alignment
    var html_attrs: any[] = [];
    forEach(align_cells, function (s: string) {
      if (s.match(/^\s*-+:\s*$/)) html_attrs.push({ align: "right" });
      else if (s.match(/^\s*:-+\s*$/)) html_attrs.push({ align: "left" });
      else if (s.match(/^\s*:-+:\s*$/)) html_attrs.push({ align: "center" });
      else html_attrs.push({});
    });

    // now for the header, avoid escaped pipes
    var head_cells = _split_on_unescaped(head.replace(/\|\s*$/, ""), "|");
    for (i = 0; i < head_cells.length; i++) {
      table[1][1].push(
        ["th", html_attrs[i] || {}].concat(this.processInline(head_cells[i].trim())),
      );
    }

    // now for body contents
    forEach(
      body.replace(/\|\s*$/gm, "").split("\n"),
      function (this: any, row: string) {
        var html_row: any[] = ["tr"];
        var cells = _split_on_unescaped(row, "|");
        for (i = 0; i < cells.length; i++) {
          html_row.push(["td", html_attrs[i] || {}].concat(this.processInline(cells[i].trim())));
        }
        table[2].push(html_row);
      },
      this,
    );

    return [table];
  };

  Markdown.dialects.Maruku.inline["{:"] = function inline_meta(
    text: string,
    _matches: any,
    out: any[],
  ) {
    if (!out.length) {
      return [2, "{:"];
    }

    // get the preceeding element
    var before = out[out.length - 1];

    if (typeof before === "string") {
      return [2, "{:"];
    }

    // match a meta hash
    var m = text.match(/^\{:([^\}]*)\}/);

    // no match, false alarm
    if (!m) {
      return [2, "{:"];
    }

    // attach the attributes to the preceeding element
    var meta = this.dialect.processMetaHash(m[1]),
      attr = extract_attr(before);

    if (!attr) {
      attr = {};
      before.splice(1, 0, attr);
    }

    for (var k in meta) {
      attr[k] = meta[k];
    }

    // cut out the string and replace it with nothing
    return [m[0].length, ""];
  };

  Markdown.dialects.Maruku.inline.__escape__ = /^\\[\\`\*_{}\[\]()#\+.!\-|:]/;

  Markdown.buildBlockOrder(Markdown.dialects.Maruku.block);
  Markdown.buildInlinePatterns(Markdown.dialects.Maruku.inline);

  var isArray: (obj: any) => boolean =
    Array.isArray ||
    function (obj: any) {
      return Object.prototype.toString.call(obj) == "[object Array]";
    };

  var forEach: (arr: any[], cb: any, thisp?: any) => any = function (arr, cb, thisp) {
    return arr.forEach(cb, thisp);
  };

  var isEmpty = function (obj: any) {
    for (var key in obj) {
      if (Object.prototype.hasOwnProperty.call(obj, key)) {
        return false;
      }
    }

    return true;
  };

  function extract_attr(jsonml: any) {
    return isArray(jsonml) &&
      jsonml.length > 1 &&
      typeof jsonml[1] === "object" &&
      !isArray(jsonml[1])
      ? jsonml[1]
      : undefined;
  }

  /**
   *  renderJsonML( jsonml[, options] ) -> String
   *  - jsonml (Array): JsonML array to render to XML
   *  - options (Object): options
   *
   *  Converts the given JsonML into well-formed XML.
   *
   *  The options currently understood are:
   *
   *  - root (Boolean): wether or not the root node should be included in the
   *    output, or just its children. The default `false` is to not include the
   *    root itself.
   */
  expose.renderJsonML = function (jsonml: any[], options?: any) {
    options = options || {};
    // include the root element in the rendered output?
    options.root = options.root || false;

    var content = [];

    if (options.root) {
      content.push(render_tree(jsonml));
    } else {
      jsonml.shift(); // get rid of the tag
      if (jsonml.length && typeof jsonml[0] === "object" && !(jsonml[0] instanceof Array)) {
        jsonml.shift(); // get rid of the attributes
      }

      while (jsonml.length) {
        content.push(render_tree(jsonml.shift()));
      }
    }

    return content.join("\n\n");
  };

  function escapeHTML(text: string) {
    return text
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function render_tree(jsonml: any): string {
    // basic case
    if (typeof jsonml === "string") {
      return escapeHTML(jsonml);
    }

    var tag = jsonml.shift(),
      attributes: Record<string, any> = {},
      content: any[] = [];

    if (jsonml.length && typeof jsonml[0] === "object" && !(jsonml[0] instanceof Array)) {
      attributes = jsonml.shift();
    }

    while (jsonml.length) {
      content.push(render_tree(jsonml.shift()));
    }

    var tag_attrs = "";
    for (var a in attributes) {
      tag_attrs += " " + a + '="' + escapeHTML(attributes[a]) + '"';
    }

    // be careful about adding whitespace here for inline elements
    if (tag == "img" || tag == "br" || tag == "hr") {
      return "<" + tag + tag_attrs + "/>";
    } else {
      return "<" + tag + tag_attrs + ">" + content.join("") + "</" + tag + ">";
    }
  }

  // ── Tree → HTML conversion ────────────────────────────────────────────
  // Tag renames live in a map so the conversion below stays a short sequence
  // of single-purpose steps.
  var HTML_NODE_NAMES: Record<string, string> = {
    bulletlist: "ul",
    numberlist: "ol",
    listitem: "li",
    para: "p",
    markdown: "html",
    inlinecode: "code",
    linebreak: "br",
    link: "a",
  };

  /** Shallow-clone the node and clone its attribute map, if it has one. */
  function clone_node(tree: any, references: any, options: any) {
    // shallow clone
    var jsonml = tree.slice(0);

    if (typeof options.preprocessTreeNode === "function") {
      jsonml = options.preprocessTreeNode(jsonml, references);
    }

    // Clone attributes if they exist
    var attrs = extract_attr(jsonml);

    if (attrs) {
      jsonml[1] = {};
      for (var key in attrs) {
        jsonml[1][key] = attrs[key];
      }
    }

    return jsonml;
  }

  /** `code_block` becomes a `pre` wrapping a `code` element. */
  function wrap_code_block(jsonml: any, attrs: any) {
    jsonml[0] = "pre";

    var at = attrs ? 2 : 1,
      code = ["code"];

    code.push.apply(code, jsonml.splice(at, jsonml.length - at));
    jsonml[at] = code;
  }

  /**
   * Resolve a `link_ref`/`img_ref` against the document references. An unknown
   * reference is not a link at all, so its original text comes back for the
   * caller to emit; otherwise the node is rewritten in place and null is
   * returned.
   */
  function resolve_reference_node(jsonml: any, attrs: any, references: any) {
    var is_link = jsonml[0] === "link_ref";

    if (!is_link && jsonml[0] !== "img_ref") return null;

    // grab this ref and clean up the attribute node
    var ref = references[attrs.ref];

    // the reference doesn't exist, so revert to plain text
    if (!ref) return attrs.original;

    delete attrs.ref;

    // add in the href and title, if present
    attrs[is_link ? "href" : "src"] = ref.href;

    if (ref.title) {
      attrs.title = ref.title;
    }

    // get rid of the unneeded original text
    delete attrs.original;

    jsonml[0] = is_link ? "a" : "img";

    return null;
  }

  /** Convert one node's tag; null unless a reference reverts to plain text. */
  function convert_node(jsonml: any, attrs: any, references: any) {
    var tag = jsonml[0];

    if (tag === "header") {
      jsonml[0] = "h" + jsonml[1].level;
      delete jsonml[1].level;
      return null;
    }

    if (tag === "code_block") {
      wrap_code_block(jsonml, attrs);
      return null;
    }

    if (tag === "img") {
      jsonml[1].src = jsonml[1].href;
      delete jsonml[1].href;
      return null;
    }

    if (tag === "markdown" && attrs) {
      delete attrs.references;
    }

    if (tag === "link_ref" || tag === "img_ref") {
      return resolve_reference_node(jsonml, attrs, references);
    }

    if (HTML_NODE_NAMES[tag]) {
      jsonml[0] = HTML_NODE_NAMES[tag];
    }

    return null;
  }

  /**
   * Index of the first child. Nodes carry their attribute map at index 1, and
   * an empty one is dropped rather than converted.
   */
  function first_child_index(jsonml: any, attrs: any) {
    if (!attrs) return 1;

    // if there are keys, skip over it
    if (!isEmpty(jsonml[1])) return 2;

    // if there aren't, remove it
    jsonml.splice(1, 1);

    return 1;
  }

  function convert_tree_to_html(tree: any, references: any, options: any) {
    options = options || {};

    var jsonml = clone_node(tree, references, options);

    // basic case
    if (typeof jsonml === "string") {
      return jsonml;
    }

    var attrs = extract_attr(jsonml),
      replacement = convert_node(jsonml, attrs, references);

    if (typeof replacement === "string") {
      return replacement;
    }
    // convert all the children
    var i = first_child_index(jsonml, attrs);

    for (; i < jsonml.length; ++i) {
      jsonml[i] = convert_tree_to_html(jsonml[i], references, options);
    }

    return jsonml;
  }

  // merges adjacent text nodes into a single node
  function merge_text_nodes(jsonml: any) {
    // skip the tag name and attribute hash
    var i = extract_attr(jsonml) ? 2 : 1;

    while (i < jsonml.length) {
      // if it's a string check the next item too
      if (typeof jsonml[i] === "string") {
        if (i + 1 < jsonml.length && typeof jsonml[i + 1] === "string") {
          // merge the second string into the first and remove it
          jsonml[i] += jsonml.splice(i + 1, 1)[0];
        } else {
          ++i;
        }
      }
      // if it's not a string recurse
      else {
        merge_text_nodes(jsonml[i]);
        ++i;
      }
    }
  }
})(
  (function () {
    if (typeof exports === "undefined") {
      window.markdown = {} as any;
      return window.markdown;
    } else {
      return exports;
    }
  })(),
);
