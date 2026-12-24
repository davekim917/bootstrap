/* Generated with bun scripts/build-workflow-guard.mjs. Includes unbash 2.2.0.
ISC License

Copyright (c) Lars Kappert

Permission to use, copy, modify, and/or distribute this software for any
purpose with or without fee is hereby granted, provided that the above
copyright notice and this permission notice appear in all copies.

THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES WITH
REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF MERCHANTABILITY
AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR ANY SPECIAL, DIRECT,
INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES WHATSOEVER RESULTING FROM
LOSS OF USE, DATA OR PROFITS, WHETHER IN AN ACTION OF CONTRACT, NEGLIGENCE OR
OTHER TORTIOUS ACTION, ARISING OUT OF OR IN CONNECTION WITH THE USE OR
PERFORMANCE OF THIS SOFTWARE.
*/
// @bun
var __require = import.meta.require;

// plugins/workflow-agents/hooks/codex-guard.ts
import { readFileSync as readFileSync4 } from "fs";

// plugins/workflow-agents/hooks/guard-policy.ts
import { existsSync as existsSync3, readdirSync as readdirSync2, statSync as statSync4 } from "fs";
import { dirname as dirname5, join as join5, resolve } from "path";

// plugins/workflow-agents/hooks/guards/block-destructive-core.ts
import { accessSync, closeSync as closeSync3, lstatSync as lstatSync2, constants as fsConstants, mkdirSync, openSync as openSync3, readFileSync as readFileSync3, readdirSync, readlinkSync as readlinkSync2, realpathSync as realpathSync4, existsSync as existsSync2, renameSync, statSync as statSync3, unlinkSync, writeFileSync } from "fs";
import { createHash as createHash3, randomBytes } from "crypto";
import { endianness, homedir as homedir3 } from "os";
import { basename as basename2, dirname as dirname4, join as join4, normalize as pathNormalize, resolve as pathResolve2 } from "path";
import { fileURLToPath as fileURLToPath2 } from "url";

// plugins/workflow-agents/hooks/guards/email-gate-core.ts
import { spawnSync } from "child_process";
import { createHash as createHash2 } from "crypto";

// plugins/workflow-agents/hooks/node_modules/unbash/dist/chars.js
var CH_TAB = 9;
var CH_NL = 10;
var CH_SPACE = 32;
var CH_BANG = 33;
var CH_DQUOTE = 34;
var CH_HASH = 35;
var CH_DOLLAR = 36;
var CH_PERCENT = 37;
var CH_AMP = 38;
var CH_SQUOTE = 39;
var CH_LPAREN = 40;
var CH_RPAREN = 41;
var CH_STAR = 42;
var CH_PLUS = 43;
var CH_COMMA = 44;
var CH_DASH = 45;
var CH_SLASH = 47;
var CH_0 = 48;
var CH_9 = 57;
var CH_COLON = 58;
var CH_SEMI = 59;
var CH_LT = 60;
var CH_EQ = 61;
var CH_GT = 62;
var CH_QUESTION = 63;
var CH_AT = 64;
var CH_A = 65;
var CH_Z = 90;
var CH_LBRACKET = 91;
var CH_BACKSLASH = 92;
var CH_RBRACKET = 93;
var CH_CARET = 94;
var CH_UNDERSCORE = 95;
var CH_BACKTICK = 96;
var CH_a = 97;
var CH_z = 122;
var CH_LBRACE = 123;
var CH_PIPE = 124;
var CH_RBRACE = 125;
var CH_TILDE = 126;

// plugins/workflow-agents/hooks/node_modules/unbash/dist/arithmetic.js
function opPrec(op) {
  switch (op) {
    case ",":
      return 1;
    case "=":
    case "+=":
    case "-=":
    case "*=":
    case "/=":
    case "%=":
    case "<<=":
    case ">>=":
    case "&=":
    case "|=":
    case "^=":
      return 2;
    case "||":
      return 4;
    case "&&":
      return 5;
    case "|":
      return 6;
    case "^":
      return 7;
    case "&":
      return 8;
    case "==":
    case "!=":
      return 9;
    case "<":
    case "<=":
    case ">":
    case ">=":
      return 10;
    case "<<":
    case ">>":
      return 11;
    case "+":
    case "-":
      return 12;
    case "*":
    case "/":
    case "%":
      return 13;
    case "**":
      return 14;
    default:
      return -1;
  }
}
function opRightAssoc(op) {
  switch (op) {
    case "=":
    case "+=":
    case "-=":
    case "*=":
    case "/=":
    case "%=":
    case "<<=":
    case ">>=":
    case "&=":
    case "|=":
    case "^=":
    case "**":
      return true;
    default:
      return false;
  }
}
function parseArithmeticExpression(src, offset = 0) {
  let pos = 0;
  const len = src.length;
  function skipWS() {
    while (pos < len) {
      const c = src.charCodeAt(pos);
      if (c === CH_SPACE || c === CH_TAB || c === CH_NL)
        pos++;
      else
        break;
    }
  }
  function tryReadBinOp() {
    if (pos >= len)
      return null;
    const c = src.charCodeAt(pos);
    const nc = pos + 1 < len ? src.charCodeAt(pos + 1) : 0;
    const nnc = pos + 2 < len ? src.charCodeAt(pos + 2) : 0;
    switch (c) {
      case CH_COMMA:
        pos++;
        return ",";
      case CH_EQ:
        if (nc === CH_EQ) {
          pos += 2;
          return "==";
        }
        pos++;
        return "=";
      case CH_BANG:
        if (nc === CH_EQ) {
          pos += 2;
          return "!=";
        }
        return null;
      case CH_LT:
        if (nc === CH_LT) {
          if (nnc === CH_EQ) {
            pos += 3;
            return "<<=";
          }
          pos += 2;
          return "<<";
        }
        if (nc === CH_EQ) {
          pos += 2;
          return "<=";
        }
        pos++;
        return "<";
      case CH_GT:
        if (nc === CH_GT) {
          if (nnc === CH_EQ) {
            pos += 3;
            return ">>=";
          }
          pos += 2;
          return ">>";
        }
        if (nc === CH_EQ) {
          pos += 2;
          return ">=";
        }
        pos++;
        return ">";
      case CH_PLUS:
        if (nc === CH_EQ) {
          pos += 2;
          return "+=";
        }
        if (nc === CH_PLUS)
          return null;
        pos++;
        return "+";
      case CH_DASH:
        if (nc === CH_EQ) {
          pos += 2;
          return "-=";
        }
        if (nc === CH_DASH)
          return null;
        pos++;
        return "-";
      case CH_STAR:
        if (nc === CH_STAR) {
          pos += 2;
          return "**";
        }
        if (nc === CH_EQ) {
          pos += 2;
          return "*=";
        }
        pos++;
        return "*";
      case CH_SLASH:
        if (nc === CH_EQ) {
          pos += 2;
          return "/=";
        }
        pos++;
        return "/";
      case CH_PERCENT:
        if (nc === CH_EQ) {
          pos += 2;
          return "%=";
        }
        pos++;
        return "%";
      case CH_PIPE:
        if (nc === CH_PIPE) {
          pos += 2;
          return "||";
        }
        if (nc === CH_EQ) {
          pos += 2;
          return "|=";
        }
        pos++;
        return "|";
      case CH_AMP:
        if (nc === CH_AMP) {
          pos += 2;
          return "&&";
        }
        if (nc === CH_EQ) {
          pos += 2;
          return "&=";
        }
        pos++;
        return "&";
      case CH_CARET:
        if (nc === CH_EQ) {
          pos += 2;
          return "^=";
        }
        pos++;
        return "^";
      case CH_QUESTION:
        pos++;
        return "?";
      default:
        return null;
    }
  }
  function parseBinExpr(minPrec) {
    let left = parseUnaryExpr();
    while (true) {
      skipWS();
      if (pos >= len)
        break;
      const saved = pos;
      const op = tryReadBinOp();
      if (!op)
        break;
      if (op === "?") {
        if (3 < minPrec) {
          pos = saved;
          break;
        }
        const consequent = parseBinExpr(1);
        skipWS();
        if (pos < len && src.charCodeAt(pos) === CH_COLON)
          pos++;
        const alternate = parseBinExpr(3);
        left = { type: "ArithmeticTernary", pos: left.pos, end: alternate.end, test: left, consequent, alternate };
        continue;
      }
      const prec = opPrec(op);
      if (prec < minPrec) {
        pos = saved;
        break;
      }
      const nextPrec = opRightAssoc(op) ? prec : prec + 1;
      const right = parseBinExpr(nextPrec);
      left = { type: "ArithmeticBinary", pos: left.pos, end: right.end, operator: op, left, right };
    }
    return left;
  }
  function parseUnaryExpr() {
    skipWS();
    if (pos >= len)
      return { type: "ArithmeticWord", pos: pos + offset, end: pos + offset, value: "" };
    const start = pos;
    const c = src.charCodeAt(pos);
    const nc = pos + 1 < len ? src.charCodeAt(pos + 1) : 0;
    if (c === CH_PLUS && nc === CH_PLUS) {
      pos += 2;
      const operand = parseUnaryExpr();
      return { type: "ArithmeticUnary", pos: start + offset, end: operand.end, operator: "++", operand, prefix: true };
    }
    if (c === CH_DASH && nc === CH_DASH) {
      pos += 2;
      const operand = parseUnaryExpr();
      return { type: "ArithmeticUnary", pos: start + offset, end: operand.end, operator: "--", operand, prefix: true };
    }
    if (c === CH_BANG) {
      pos++;
      const operand = parseUnaryExpr();
      return { type: "ArithmeticUnary", pos: start + offset, end: operand.end, operator: "!", operand, prefix: true };
    }
    if (c === CH_TILDE) {
      pos++;
      const operand = parseUnaryExpr();
      return { type: "ArithmeticUnary", pos: start + offset, end: operand.end, operator: "~", operand, prefix: true };
    }
    if (c === CH_PLUS && nc !== CH_PLUS && nc !== CH_EQ) {
      pos++;
      const operand = parseUnaryExpr();
      return { type: "ArithmeticUnary", pos: start + offset, end: operand.end, operator: "+", operand, prefix: true };
    }
    if (c === CH_DASH && nc !== CH_DASH && nc !== CH_EQ) {
      pos++;
      const operand = parseUnaryExpr();
      return { type: "ArithmeticUnary", pos: start + offset, end: operand.end, operator: "-", operand, prefix: true };
    }
    return parsePostfixExpr();
  }
  function parsePostfixExpr() {
    const operand = parseAtom();
    skipWS();
    if (pos + 1 < len) {
      const c = src.charCodeAt(pos);
      const nc = src.charCodeAt(pos + 1);
      if (c === CH_PLUS && nc === CH_PLUS) {
        pos += 2;
        return { type: "ArithmeticUnary", pos: operand.pos, end: pos + offset, operator: "++", operand, prefix: false };
      }
      if (c === CH_DASH && nc === CH_DASH) {
        pos += 2;
        return { type: "ArithmeticUnary", pos: operand.pos, end: pos + offset, operator: "--", operand, prefix: false };
      }
    }
    return operand;
  }
  function parseAtom() {
    skipWS();
    if (pos >= len)
      return { type: "ArithmeticWord", pos: pos + offset, end: pos + offset, value: "" };
    const c = src.charCodeAt(pos);
    if (c === CH_LPAREN) {
      const start = pos;
      pos++;
      const expr = parseBinExpr(0);
      skipWS();
      if (pos < len && src.charCodeAt(pos) === CH_RPAREN)
        pos++;
      return { type: "ArithmeticGroup", pos: start + offset, end: pos + offset, expression: expr };
    }
    if (c === CH_DOLLAR) {
      return readDollarAtom();
    }
    return readWordAtom();
  }
  function readDollarAtom() {
    const start = pos;
    pos++;
    if (pos >= len)
      return { type: "ArithmeticWord", pos: start + offset, end: pos + offset, value: "$" };
    const c = src.charCodeAt(pos);
    if (c === CH_LPAREN) {
      if (pos + 1 < len && src.charCodeAt(pos + 1) === CH_LPAREN) {
        pos += 2;
        let depth = 1;
        while (pos < len && depth > 0) {
          if (src.charCodeAt(pos) === CH_LPAREN && pos + 1 < len && src.charCodeAt(pos + 1) === CH_LPAREN) {
            depth++;
            pos += 2;
          } else if (src.charCodeAt(pos) === CH_RPAREN && pos + 1 < len && src.charCodeAt(pos + 1) === CH_RPAREN) {
            depth--;
            if (depth > 0)
              pos += 2;
            else
              pos += 2;
          } else
            pos++;
        }
      } else {
        pos++;
        let depth = 1;
        while (pos < len && depth > 0) {
          const ch = src.charCodeAt(pos);
          if (ch === CH_LPAREN)
            depth++;
          else if (ch === CH_RPAREN)
            depth--;
          pos++;
        }
      }
    } else if (c === CH_LBRACE) {
      pos++;
      let depth = 1;
      while (pos < len && depth > 0) {
        const ch = src.charCodeAt(pos);
        if (ch === CH_LBRACE)
          depth++;
        else if (ch === CH_RBRACE)
          depth--;
        pos++;
      }
    } else {
      while (pos < len) {
        const ch = src.charCodeAt(pos);
        if (ch >= CH_a && ch <= CH_z || ch >= CH_A && ch <= CH_Z || ch >= CH_0 && ch <= CH_9 || ch === CH_UNDERSCORE)
          pos++;
        else
          break;
      }
    }
    return { type: "ArithmeticWord", pos: start + offset, end: pos + offset, value: src.slice(start, pos) };
  }
  function readWordAtom() {
    const start = pos;
    while (pos < len) {
      const c = src.charCodeAt(pos);
      if (c >= CH_0 && c <= CH_9 || c >= CH_A && c <= CH_Z || c >= CH_a && c <= CH_z || c === CH_UNDERSCORE || c === 35) {
        pos++;
      } else
        break;
    }
    if (pos > start && pos < len && src.charCodeAt(pos) === CH_LBRACKET) {
      pos++;
      let depth = 1;
      while (pos < len && depth > 0) {
        const c = src.charCodeAt(pos);
        if (c === CH_LBRACKET)
          depth++;
        else if (c === CH_RBRACKET)
          depth--;
        pos++;
      }
    }
    if (pos === start) {
      pos++;
      return { type: "ArithmeticWord", pos: start + offset, end: pos + offset, value: src.slice(start, pos) };
    }
    return { type: "ArithmeticWord", pos: start + offset, end: pos + offset, value: src.slice(start, pos) };
  }
  skipWS();
  if (pos >= len)
    return null;
  const result = parseBinExpr(0);
  skipWS();
  return result;
}

// plugins/workflow-agents/hooks/node_modules/unbash/dist/word.js
function dequoteValue(parts) {
  let s = "";
  for (const c of parts)
    s += c.type === "Literal" ? c.value : c.text;
  return s;
}

class WordImpl {
  static _resolve;
  text;
  pos;
  end;
  #source;
  #parts;
  #value = null;
  constructor(text, pos, end, source) {
    this.text = text;
    this.pos = pos;
    this.end = end;
    this.#source = source ?? "";
    this.#parts = source !== undefined ? null : undefined;
  }
  get value() {
    if (this.#value === null) {
      const parts = this.parts;
      if (!parts) {
        this.#value = this.text;
      } else {
        let s = "";
        for (const p of parts) {
          switch (p.type) {
            case "Literal":
            case "SingleQuoted":
            case "AnsiCQuoted":
              s += p.value;
              break;
            case "DoubleQuoted":
            case "LocaleString":
              s += dequoteValue(p.parts);
              break;
            default:
              s += p.text;
              break;
          }
        }
        this.#value = s;
      }
    }
    return this.#value;
  }
  get parts() {
    if (this.#parts === null) {
      this.#parts = WordImpl._resolve(this.#source, this) ?? undefined;
    }
    return this.#parts;
  }
  set parts(v) {
    this.#parts = v ?? undefined;
  }
  toJSON() {
    return { text: this.text, pos: this.pos, end: this.end, parts: this.parts, value: this.value };
  }
}

// plugins/workflow-agents/hooks/node_modules/unbash/dist/lexer.js
var Token = {
  Word: 0,
  Assignment: 1,
  Semi: 2,
  Newline: 3,
  Pipe: 4,
  And: 5,
  Or: 6,
  Amp: 7,
  LParen: 8,
  RParen: 9,
  LBrace: 10,
  RBrace: 11,
  Bang: 12,
  If: 13,
  Then: 14,
  Else: 15,
  Elif: 16,
  Fi: 17,
  Do: 18,
  Done: 19,
  For: 20,
  While: 21,
  Until: 22,
  In: 23,
  Case: 24,
  Esac: 25,
  Function: 26,
  DoubleSemi: 27,
  SemiAmp: 28,
  DoubleSemiAmp: 29,
  Select: 30,
  DblLBracket: 31,
  DblRBracket: 32,
  EOF: 33,
  ArithCmd: 34,
  Coproc: 35,
  Redirect: 36
};

class TokenValue {
  token = Token.EOF;
  value = "";
  pos = 0;
  end = 0;
  fileDescriptor = undefined;
  variableName = undefined;
  content = undefined;
  targetPos = 0;
  targetEnd = 0;
  reset() {
    this.token = Token.EOF;
    this.value = "";
    this.pos = 0;
    this.end = 0;
    this.fileDescriptor = undefined;
    this.variableName = undefined;
    this.content = undefined;
    this.targetPos = 0;
    this.targetEnd = 0;
  }
  copyFrom(other) {
    this.token = other.token;
    this.value = other.value;
    this.pos = other.pos;
    this.end = other.end;
    this.fileDescriptor = other.fileDescriptor;
    this.variableName = other.variableName;
    this.content = other.content;
    this.targetPos = other.targetPos;
    this.targetEnd = other.targetEnd;
  }
}
var RESERVED_WORDS = {
  if: Token.If,
  then: Token.Then,
  else: Token.Else,
  elif: Token.Elif,
  fi: Token.Fi,
  do: Token.Do,
  done: Token.Done,
  for: Token.For,
  while: Token.While,
  until: Token.Until,
  in: Token.In,
  case: Token.Case,
  esac: Token.Esac,
  function: Token.Function,
  select: Token.Select,
  coproc: Token.Coproc,
  "!": Token.Bang,
  "{": Token.LBrace,
  "}": Token.RBrace
};
var charType = new Uint8Array(128);
charType[CH_PIPE] = 1;
charType[CH_AMP] = 1;
charType[CH_SEMI] = 1;
charType[CH_LPAREN] = 1;
charType[CH_RPAREN] = 1;
charType[CH_LT] = 1;
charType[CH_GT] = 1;
charType[CH_SPACE] = 1;
charType[CH_TAB] = 1;
charType[CH_NL] = 1;
charType[CH_BACKSLASH] = 2;
charType[CH_SQUOTE] = 2;
charType[CH_DQUOTE] = 2;
charType[CH_DOLLAR] = 2;
charType[CH_BACKTICK] = 2;
charType[CH_LBRACE] = 2;
function findUnnested(s, target) {
  let depth = 0;
  for (let i = 0;i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c === CH_BACKSLASH) {
      i++;
      continue;
    }
    if (c === CH_LBRACE) {
      depth++;
      continue;
    }
    if (c === CH_RBRACE) {
      if (depth > 0)
        depth--;
      continue;
    }
    if (c === CH_SQUOTE) {
      i++;
      while (i < s.length && s.charCodeAt(i) !== CH_SQUOTE)
        i++;
      continue;
    }
    if (c === CH_DQUOTE) {
      i++;
      while (i < s.length && s.charCodeAt(i) !== CH_DQUOTE) {
        if (s.charCodeAt(i) === CH_BACKSLASH)
          i++;
        i++;
      }
      continue;
    }
    if (c === target && depth === 0)
      return i;
  }
  return -1;
}
var isIdChar = new Uint8Array(128);
for (let i = CH_a;i <= CH_z; i++)
  isIdChar[i] = 3;
for (let i = CH_A;i <= CH_Z; i++)
  isIdChar[i] = 3;
for (let i = CH_0;i <= CH_9; i++)
  isIdChar[i] = 2;
isIdChar[CH_UNDERSCORE] = 3;
var extglobPrefix = new Uint8Array(128);
extglobPrefix[CH_QUESTION] = 1;
extglobPrefix[CH_AT] = 1;
extglobPrefix[CH_STAR] = 1;
extglobPrefix[CH_PLUS] = 1;
extglobPrefix[CH_BANG] = 1;
extglobPrefix[CH_EQ] = 1;
var extglobOp = {
  [CH_QUESTION]: "?",
  [CH_AT]: "@",
  [CH_STAR]: "*",
  [CH_PLUS]: "+",
  [CH_BANG]: "!"
};
function isDQChild(p) {
  const t = p.type;
  return t === "Literal" || t === "SimpleExpansion" || t === "ParameterExpansion" || t === "CommandExpansion" || t === "ArithmeticExpansion";
}
function isAllDigits(text) {
  for (let i = 0;i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c < CH_0 || c > CH_9)
      return false;
  }
  return text.length > 0;
}
function isAssignmentWord(text) {
  const eqIdx = text.indexOf("=");
  if (eqIdx <= 0)
    return false;
  let c = text.charCodeAt(0);
  if (c >= 128 || !(isIdChar[c] & 1))
    return false;
  let i = 1;
  for (;i < eqIdx; i++) {
    c = text.charCodeAt(i);
    if (c >= 128 || !(isIdChar[c] & 2))
      break;
  }
  if (i === eqIdx)
    return true;
  if (c === CH_PLUS && i + 1 === eqIdx)
    return true;
  if (c === CH_LBRACKET) {
    const rbIdx = text.indexOf("]", i + 1);
    if (rbIdx > i && (rbIdx + 1 === eqIdx || text.charCodeAt(rbIdx + 1) === CH_PLUS && rbIdx + 2 === eqIdx))
      return true;
  }
  return false;
}
function setToken(out, token, value, pos = 0, end = 0) {
  out.token = token;
  out.value = value;
  out.pos = pos;
  out.end = end;
  out.fileDescriptor = undefined;
  out.variableName = undefined;
  out.content = undefined;
}
var LexContext = {
  Normal: 0,
  CommandStart: 1,
  TestMode: 2
};
function scanBraceExpansion(src, pos, len) {
  const nextCh = pos + 1 < len ? src.charCodeAt(pos + 1) : 0;
  if (nextCh <= CH_SPACE || nextCh === CH_RBRACE)
    return -1;
  let depth = 1;
  let hasSep = false;
  let scanPos = pos + 1;
  while (scanPos < len && depth > 0) {
    const bc = src.charCodeAt(scanPos);
    if (bc === CH_LBRACE)
      depth++;
    else if (bc === CH_RBRACE) {
      if (--depth === 0)
        break;
    } else if (bc <= CH_SPACE || bc === CH_SEMI || bc === CH_PIPE || bc === CH_AMP)
      return -1;
    else if (depth === 1 && (bc === 44 || bc === 46 && scanPos + 1 < len && src.charCodeAt(scanPos + 1) === 46))
      hasSep = true;
    if (bc === CH_BACKSLASH)
      scanPos++;
    scanPos++;
  }
  if (depth === 0 && hasSep)
    return scanPos + 1;
  return -1;
}

class Lexer {
  src;
  pos;
  current;
  nextState;
  hasPeek;
  pendingHereDocs;
  collectedExpansions;
  _errors = null;
  _buildParts = false;
  constructor(src) {
    this.src = src;
    this.pos = 0;
    this.current = new TokenValue;
    this.nextState = new TokenValue;
    this.hasPeek = false;
    this.pendingHereDocs = [];
    this.collectedExpansions = [];
    if (src.charCodeAt(0) === CH_HASH && src.charCodeAt(1) === CH_BANG) {
      const nl = src.indexOf(`
`);
      this.pos = nl === -1 ? src.length : nl + 1;
    }
  }
  get errors() {
    return this._errors ?? (this._errors = []);
  }
  getCollectedExpansions() {
    return this.collectedExpansions;
  }
  getPos() {
    return this.pos;
  }
  buildWordParts(startPos) {
    this._buildParts = true;
    this.pos = startPos;
    const ch = this.src.charCodeAt(startPos);
    if ((ch === 60 || ch === 62) && startPos + 1 < this.src.length && this.src.charCodeAt(startPos + 1) === 40) {
      this.pos = startPos + 2;
      const inner = this.extractBalanced();
      const text = this.src.slice(startPos, this.pos);
      const part = {
        type: "ProcessSubstitution",
        text,
        operator: ch === 60 ? "<" : ">",
        script: undefined,
        inner: inner ?? undefined
      };
      const exp = { inner: inner ?? undefined, _part: part };
      this.collectedExpansions.push(exp);
      if (this.pos < this.src.length) {
        this.readWordText();
        if (this._wordParts) {
          this._wordParts.unshift(part);
        } else {
          this._wordParts = [part];
        }
      } else {
        this._wordParts = [part];
      }
    } else {
      this.readWordText();
    }
    return this._wordParts;
  }
  buildHereDocParts(bodyPos, bodyEnd) {
    this._buildParts = true;
    const src = this.src;
    const parts = [];
    let litBuf = "";
    let litStart = bodyPos;
    let i = bodyPos;
    const flushLit = () => {
      if (litBuf) {
        parts.push({ type: "Literal", value: litBuf, text: src.slice(litStart, i) });
        litBuf = "";
      }
    };
    while (i < bodyEnd) {
      const ch = src.charCodeAt(i);
      if (ch === 92) {
        if (i + 1 < bodyEnd) {
          const nc = src.charCodeAt(i + 1);
          if (nc === 36 || nc === 96 || nc === 92) {
            litBuf += String.fromCharCode(nc);
            i += 2;
            continue;
          }
        }
        litBuf += "\\";
        i++;
        continue;
      }
      if (ch === 36) {
        flushLit();
        litStart = i;
        this.pos = i;
        this.readDollar();
        if (this._resultPart) {
          parts.push(this._resultPart);
          litStart = this.pos;
        } else {
          litBuf += src.slice(i, this.pos);
        }
        i = this.pos;
        continue;
      }
      if (ch === 96) {
        flushLit();
        litStart = i;
        this.pos = i;
        this.readBacktickExpansion();
        if (this._resultPart) {
          parts.push(this._resultPart);
          litStart = this.pos;
        } else {
          litBuf += src.slice(i, this.pos);
        }
        i = this.pos;
        continue;
      }
      litBuf += src[i];
      i++;
    }
    flushLit();
    return parts.length > 1 || parts.length === 1 && parts[0].type !== "Literal" ? parts : null;
  }
  registerHereDocTarget(target) {
    for (const hd of this.pendingHereDocs) {
      if (!hd.target) {
        hd.target = target;
        return;
      }
    }
  }
  readTestRegexWord() {
    this.hasPeek = false;
    const chars = [CH_LPAREN, CH_RPAREN, CH_PIPE, CH_LT, CH_GT];
    const saved = chars.map((c) => charType[c]);
    for (const c of chars)
      charType[c] = 0;
    try {
      this.skipSpacesAndTabs();
      this.readWord(this.current, LexContext.Normal, this.pos);
      return this.current;
    } finally {
      for (let i = 0;i < chars.length; i++)
        charType[chars[i]] = saved[i];
    }
  }
  readCStyleForExprs() {
    this.hasPeek = false;
    const src = this.src;
    const len = src.length;
    while (this.pos < len && (src.charCodeAt(this.pos) === CH_SPACE || src.charCodeAt(this.pos) === CH_TAB))
      this.pos++;
    if (this.pos < len && src.charCodeAt(this.pos) === CH_LPAREN)
      this.pos++;
    const starts = [this.pos, 0, 0];
    const parts = ["", "", "", 0, 0, 0];
    let partIdx = 0;
    let depth = 1;
    let partStart = this.pos;
    while (this.pos < len && depth > 0) {
      const c = src.charCodeAt(this.pos);
      if (c === CH_LPAREN) {
        depth++;
        this.pos++;
      } else if (c === CH_RPAREN) {
        depth--;
        if (depth === 0) {
          const raw = src.slice(partStart, this.pos);
          parts[partIdx] = raw.trim();
          parts[3 + partIdx] = starts[partIdx] + raw.length - raw.trimStart().length;
          this.pos++;
          while (this.pos < len && (src.charCodeAt(this.pos) === CH_SPACE || src.charCodeAt(this.pos) === CH_TAB))
            this.pos++;
          if (this.pos < len && src.charCodeAt(this.pos) === CH_RPAREN)
            this.pos++;
          break;
        }
        this.pos++;
      } else if (c === CH_SEMI && depth === 1) {
        const raw = src.slice(partStart, this.pos);
        parts[partIdx] = raw.trim();
        parts[3 + partIdx] = starts[partIdx] + raw.length - raw.trimStart().length;
        if (partIdx < 2)
          partIdx++;
        this.pos++;
        partStart = this.pos;
        starts[partIdx] = partStart;
      } else if (c === CH_SQUOTE) {
        this.pos++;
        this.skipSQ();
      } else if (c === CH_DQUOTE) {
        this.pos++;
        this.skipDQ();
      } else {
        this.pos++;
      }
    }
    return parts;
  }
  peek(ctx = LexContext.Normal) {
    if (!this.hasPeek) {
      this.readNext(this.nextState, ctx);
      this.hasPeek = true;
    }
    return this.nextState;
  }
  next(ctx = LexContext.Normal) {
    if (this.hasPeek) {
      this.hasPeek = false;
      const temp = this.current;
      this.current = this.nextState;
      this.nextState = temp;
      return this.current;
    }
    this.readNext(this.current, ctx);
    return this.current;
  }
  unshift(tok) {
    this.nextState.copyFrom(tok);
    this.hasPeek = true;
  }
  readNext(out, ctx) {
    const src = this.src;
    const len = src.length;
    let pos = this.pos;
    while (pos < len) {
      const ch = src.charCodeAt(pos);
      if (ch === CH_SPACE || ch === CH_TAB) {
        pos++;
        continue;
      }
      if (ch === CH_BACKSLASH && pos + 1 < len && src.charCodeAt(pos + 1) === CH_NL) {
        pos += 2;
        continue;
      }
      if (ch === CH_NL && ctx === LexContext.TestMode) {
        pos++;
        continue;
      }
      break;
    }
    this.pos = pos;
    if (pos >= len) {
      setToken(out, Token.EOF, "", pos, pos);
      return;
    }
    const tokenStart = pos;
    const ch = src.charCodeAt(pos);
    if (ch === CH_HASH) {
      while (this.pos < len && src.charCodeAt(this.pos) !== CH_NL)
        this.pos++;
      this.readNext(out, ctx);
      return;
    }
    if (ch === CH_NL) {
      this.pos++;
      this.consumePendingHereDocs();
      setToken(out, Token.Newline, `
`, tokenStart, this.pos);
      return;
    }
    if (ctx === LexContext.TestMode && (ch === CH_LT || ch === CH_GT)) {
      this.pos++;
      setToken(out, Token.Word, ch === CH_LT ? "<" : ">", tokenStart, this.pos);
      return;
    }
    if (this.tryReadOperator(out, ch, ctx, tokenStart))
      return;
    this.readWord(out, ctx, tokenStart);
  }
  tryReadOperator(out, ch, ctx, tokenStart) {
    const src = this.src;
    const pos = this.pos;
    const next = pos + 1 < src.length ? src.charCodeAt(pos + 1) : 0;
    switch (ch) {
      case CH_SEMI:
        if (next === CH_SEMI) {
          if (pos + 2 < src.length && src.charCodeAt(pos + 2) === CH_AMP) {
            this.pos += 3;
            setToken(out, Token.DoubleSemiAmp, ";;&", tokenStart, this.pos);
            return true;
          }
          this.pos += 2;
          setToken(out, Token.DoubleSemi, ";;", tokenStart, this.pos);
          return true;
        }
        if (next === CH_AMP) {
          this.pos += 2;
          setToken(out, Token.SemiAmp, ";&", tokenStart, this.pos);
          return true;
        }
        this.pos++;
        setToken(out, Token.Semi, ";", tokenStart, this.pos);
        return true;
      case CH_PIPE:
        if (next === CH_PIPE) {
          this.pos += 2;
          setToken(out, Token.Or, "||", tokenStart, this.pos);
          return true;
        }
        if (next === CH_AMP) {
          this.pos += 2;
          setToken(out, Token.Pipe, "|&", tokenStart, this.pos);
          return true;
        }
        this.pos++;
        setToken(out, Token.Pipe, "|", tokenStart, this.pos);
        return true;
      case CH_AMP:
        if (next === CH_AMP) {
          this.pos += 2;
          setToken(out, Token.And, "&&", tokenStart, this.pos);
          return true;
        }
        if (next === CH_GT) {
          this.pos += 2;
          const append = this.pos < src.length && src.charCodeAt(this.pos) === CH_GT;
          if (append)
            this.pos++;
          this.skipSpacesAndTabs();
          this._redirectTargetPos = this.pos;
          if (this.pos < src.length && src.charCodeAt(this.pos) !== CH_NL)
            this.readWordText();
          this.redirectToken(out, append ? "&>>" : "&>", tokenStart);
          return true;
        }
        this.pos++;
        setToken(out, Token.Amp, "&", tokenStart, this.pos);
        return true;
      case CH_LPAREN:
        if (ctx === LexContext.CommandStart && next === CH_LPAREN) {
          this.readArithmeticCommand(out, tokenStart);
          return true;
        }
        this.pos++;
        setToken(out, Token.LParen, "(", tokenStart, this.pos);
        return true;
      case CH_RPAREN:
        this.pos++;
        setToken(out, Token.RParen, ")", tokenStart, this.pos);
        return true;
      case CH_LT:
      case CH_GT:
        return this.readRedirection(out, tokenStart);
      default:
        return false;
    }
  }
  readRedirection(out, tokenStart) {
    const src = this.src;
    const ch = src.charCodeAt(this.pos);
    let op = "";
    if (ch === CH_LT) {
      this.pos++;
      const next = this.pos < src.length ? src.charCodeAt(this.pos) : 0;
      if (next === CH_LT) {
        this.pos++;
        const third = this.pos < src.length ? src.charCodeAt(this.pos) : 0;
        if (third === CH_LT) {
          this.pos++;
          this.skipSpacesAndTabs();
          this._redirectTargetPos = this.pos;
          if (this.pos < src.length && src.charCodeAt(this.pos) !== CH_NL)
            this.readWordText();
          this.redirectToken(out, "<<<", tokenStart);
          return true;
        }
        const dash = third === CH_DASH;
        if (dash)
          this.pos++;
        this.skipSpacesAndTabs();
        this.readHereDocDelimiter();
        this.pendingHereDocs.push({ delimiter: this._hereDelim, strip: dash, quoted: this._hereQuoted });
        setToken(out, Token.Redirect, dash ? "<<-" : "<<", tokenStart, this.pos);
        out.content = this._hereDelim;
        return true;
      }
      if (next === CH_LPAREN) {
        this.readProcessSubstitution(out, "<", tokenStart);
        return true;
      }
      if (next === CH_GT) {
        op = "<>";
        this.pos++;
      } else if (next === CH_AMP) {
        op = "<&";
        this.pos++;
      } else {
        op = "<";
      }
    } else if (ch === CH_GT) {
      this.pos++;
      const next = this.pos < src.length ? src.charCodeAt(this.pos) : 0;
      if (next === CH_LPAREN) {
        this.readProcessSubstitution(out, ">", tokenStart);
        return true;
      }
      if (next === CH_GT) {
        op = ">>";
        this.pos++;
      } else if (next === CH_AMP) {
        op = ">&";
        this.pos++;
      } else if (next === CH_PIPE) {
        op = ">|";
        this.pos++;
      } else {
        op = ">";
      }
    }
    this.skipSpacesAndTabs();
    if (this.pos < src.length) {
      const nc = src.charCodeAt(this.pos);
      if ((nc === CH_LT || nc === CH_GT) && this.pos + 1 < src.length && src.charCodeAt(this.pos + 1) === CH_LPAREN) {
        const psStart = this.pos;
        this.pos += 2;
        this.extractBalanced();
        const psText = src.slice(psStart, this.pos);
        setToken(out, Token.Redirect, op, tokenStart, this.pos);
        out.content = psText;
        out.targetPos = psStart;
        out.targetEnd = this.pos;
        return true;
      }
      this._redirectTargetPos = this.pos;
      if (nc !== CH_NL)
        this.readWordText();
    }
    this.redirectToken(out, op, tokenStart);
    return true;
  }
  redirectToken(out, operator, tokenStart) {
    setToken(out, Token.Redirect, operator, tokenStart, this.pos);
    out.content = this._wordText;
    out.targetPos = this._redirectTargetPos;
    out.targetEnd = this.pos;
  }
  readProcessSubstitution(out, operator, tokenStart) {
    this.pos++;
    this.extractBalanced();
    const text = this.src.slice(tokenStart, this.pos);
    setToken(out, Token.Word, text, tokenStart, this.pos);
  }
  readHereDocDelimiter() {
    const src = this.src;
    const len = src.length;
    let delimiter = "";
    if (this.pos < len && src.charCodeAt(this.pos) === CH_SQUOTE) {
      this.pos++;
      const start = this.pos;
      while (this.pos < len && src.charCodeAt(this.pos) !== CH_SQUOTE)
        this.pos++;
      delimiter = src.slice(start, this.pos);
      if (this.pos < len)
        this.pos++;
      this._hereDelim = delimiter;
      this._hereQuoted = true;
      return;
    } else if (this.pos < len && src.charCodeAt(this.pos) === CH_DQUOTE) {
      this.pos++;
      while (this.pos < len && src.charCodeAt(this.pos) !== CH_DQUOTE) {
        if (src.charCodeAt(this.pos) === CH_BACKSLASH)
          this.pos++;
        delimiter += src[this.pos];
        this.pos++;
      }
      if (this.pos < len)
        this.pos++;
      this._hereDelim = delimiter;
      this._hereQuoted = true;
      return;
    } else if (this.pos < len && src.charCodeAt(this.pos) === CH_BACKSLASH) {
      while (this.pos < len) {
        const c = src.charCodeAt(this.pos);
        if (c < 128 && charType[c] & 1)
          break;
        if (c === CH_BACKSLASH)
          this.pos++;
        if (this.pos < len) {
          delimiter += src[this.pos];
          this.pos++;
        }
      }
      this._hereDelim = delimiter;
      this._hereQuoted = true;
      return;
    } else {
      const start = this.pos;
      while (this.pos < len) {
        const c = src.charCodeAt(this.pos);
        if (c < 128 && charType[c] & 1)
          break;
        this.pos++;
      }
      this._hereDelim = src.slice(start, this.pos);
      this._hereQuoted = false;
    }
  }
  consumePendingHereDocs() {
    for (const hd of this.pendingHereDocs) {
      const bodyPos = this.pos;
      const body = this.readHereDocBody(hd.delimiter, hd.strip);
      if (hd.target) {
        hd.target.content = body;
        if (hd.quoted) {
          hd.target.heredocQuoted = true;
        } else if (body) {
          const parsed = this.parseHereDocBody(body, bodyPos);
          if (parsed)
            hd.target.body = parsed;
        }
      }
    }
    this.pendingHereDocs.length = 0;
  }
  readHereDocBody(delimiter, strip) {
    const src = this.src;
    const len = src.length;
    const dLen = delimiter.length;
    const bodyStart = this.pos;
    while (this.pos < len) {
      let lineStart = this.pos;
      let lineEnd = src.indexOf(`
`, this.pos);
      if (lineEnd === -1)
        lineEnd = len;
      if (strip) {
        while (lineStart < lineEnd && src.charCodeAt(lineStart) === CH_TAB)
          lineStart++;
      }
      if (lineEnd - lineStart === dLen && src.startsWith(delimiter, lineStart)) {
        const body = src.slice(bodyStart, this.pos);
        this.pos = lineEnd < len ? lineEnd + 1 : lineEnd;
        return body;
      }
      this.pos = lineEnd < len ? lineEnd + 1 : lineEnd;
    }
    return src.slice(bodyStart, this.pos);
  }
  parseHereDocBody(body, bodyPos) {
    let hasExpansion = false;
    for (let i = 0;i < body.length; i++) {
      const c = body.charCodeAt(i);
      if (c === CH_BACKTICK) {
        hasExpansion = true;
        break;
      }
      if (c === CH_DOLLAR) {
        const next = i + 1 < body.length ? body.charCodeAt(i + 1) : 0;
        if (next === CH_LBRACE || next === CH_LPAREN || next === CH_DOLLAR || next >= CH_a && next <= CH_z || next >= CH_A && next <= CH_Z || next === CH_UNDERSCORE || next === CH_BANG || next === CH_HASH || next === CH_AT || next === CH_STAR || next === CH_QUESTION || next === CH_DASH || next >= CH_0 && next <= CH_9) {
          hasExpansion = true;
          break;
        }
      }
      if (c === CH_BACKSLASH)
        i++;
    }
    if (!hasExpansion)
      return null;
    return new WordImpl(body, bodyPos, bodyPos + body.length);
  }
  _wordText = "";
  _wordQuoted = false;
  _wordHasExpansions = false;
  _wordParts = null;
  _redirectTargetPos = 0;
  _resultText = "";
  _resultHasExpansion = false;
  _resultPart;
  _dqText = "";
  _dqHasExpansions = false;
  _dqParts = null;
  _hereDelim = "";
  _hereQuoted = false;
  readWord(out, ctx, tokenStart = 0) {
    this.readWordText();
    const text = this._wordText;
    const hasExpansions = this._wordHasExpansions;
    const quoted = this._wordQuoted;
    const wordEnd = this.pos;
    if (ctx === LexContext.CommandStart) {
      if (!hasExpansions && !quoted) {
        const fc = text.charCodeAt(0);
        if ((fc >= CH_a && fc <= CH_z && text.length <= 8 || fc === CH_BANG || fc === CH_LBRACE || fc === CH_RBRACE) && text in RESERVED_WORDS) {
          setToken(out, RESERVED_WORDS[text], text, tokenStart, wordEnd);
          return;
        }
        if (fc === CH_LBRACKET && text === "[[") {
          setToken(out, Token.DblLBracket, text, tokenStart, wordEnd);
          return;
        }
      }
      if (isAssignmentWord(text)) {
        setToken(out, Token.Assignment, text, tokenStart, wordEnd);
        return;
      }
    }
    if (!hasExpansions && !quoted && text === "]]") {
      setToken(out, Token.DblRBracket, text, tokenStart, wordEnd);
      return;
    }
    if (!hasExpansions && this.pos < this.src.length) {
      const nc = this.src.charCodeAt(this.pos);
      if (nc === CH_LT || nc === CH_GT) {
        if (text.charCodeAt(0) >= CH_0 && text.charCodeAt(0) <= CH_9 && isAllDigits(text)) {
          const fd = Number.parseInt(text, 10);
          if (this.readRedirection(out, tokenStart)) {
            out.fileDescriptor = fd;
            return;
          }
        }
        if (text.charCodeAt(0) === CH_LBRACE && text.charCodeAt(text.length - 1) === CH_RBRACE && text.length > 2) {
          const varname = text.slice(1, -1);
          if (this.readRedirection(out, tokenStart)) {
            out.variableName = varname;
            return;
          }
        }
      }
    }
    setToken(out, Token.Word, text, tokenStart, wordEnd);
  }
  readWordText() {
    const src = this.src;
    const len = src.length;
    let pos = this.pos;
    const fastStart = pos;
    while (pos < len) {
      const c = src.charCodeAt(pos);
      if (c < 128 && charType[c])
        break;
      pos++;
    }
    const exitCh = pos < len ? src.charCodeAt(pos) : 0;
    if (pos >= len || charType[exitCh] & 1 && !(exitCh === CH_LPAREN && pos > fastStart && extglobPrefix[src.charCodeAt(pos - 1)])) {
      this.pos = pos;
      this._wordText = pos > fastStart ? src.slice(fastStart, pos) : "";
      this._wordQuoted = false;
      this._wordHasExpansions = false;
      if (this._buildParts)
        this._wordParts = null;
      return;
    }
    let text = pos > fastStart ? src.slice(fastStart, pos) : "";
    let quoted = false;
    let hasExpansions = false;
    const bp = this._buildParts;
    let parts;
    let litBuf = "";
    let litStart = 0;
    if (bp) {
      parts = [];
      litBuf = text;
      litStart = fastStart;
    }
    while (pos < len) {
      const ch = src.charCodeAt(pos);
      if (ch >= 128 || !charType[ch]) {
        const runStart = pos;
        pos++;
        while (pos < len) {
          const c = src.charCodeAt(pos);
          if (c < 128 && charType[c])
            break;
          pos++;
        }
        const chunk = src.slice(runStart, pos);
        text += chunk;
        if (bp)
          litBuf += chunk;
        continue;
      }
      if (charType[ch] & 1) {
        if (ch === CH_LPAREN && text.length > 0 && extglobPrefix[text.charCodeAt(text.length - 1)]) {
          const prefixChar = text.charCodeAt(text.length - 1);
          pos++;
          const innerStart = pos;
          let depth = 1;
          while (pos < len && depth > 0) {
            const c = src.charCodeAt(pos);
            if (c === CH_LPAREN)
              depth++;
            else if (c === CH_RPAREN)
              depth--;
            pos++;
          }
          const pattern = src.slice(innerStart, pos - 1);
          const eg = "(" + src.slice(innerStart, pos);
          text += eg;
          if (bp && prefixChar !== CH_EQ) {
            if (litBuf.length > 0) {
              const trimmed = litBuf.slice(0, -1);
              if (trimmed)
                parts.push({ type: "Literal", value: trimmed, text: src.slice(litStart, innerStart - 2) });
              litBuf = "";
            }
            const op = extglobOp[prefixChar];
            const fullText = op + eg;
            parts.push({ type: "ExtendedGlob", text: fullText, operator: op, pattern });
            litStart = pos;
          } else if (bp) {
            litBuf += eg;
          }
          continue;
        }
        break;
      }
      if (ch === CH_BACKSLASH) {
        pos++;
        if (pos < len) {
          if (src.charCodeAt(pos) === CH_NL) {
            pos++;
          } else {
            quoted = true;
            const escaped = src[pos++];
            text += escaped;
            if (bp)
              litBuf += escaped;
          }
        }
        continue;
      }
      if (ch === CH_SQUOTE) {
        const sqStart = pos;
        quoted = true;
        pos++;
        const start = pos;
        while (pos < len && src.charCodeAt(pos) !== CH_SQUOTE)
          pos++;
        const value = src.slice(start, pos);
        text += value;
        if (pos < len)
          pos++;
        else
          this.errors.push({ message: "unterminated single quote", pos: start - 1 });
        if (bp) {
          if (litBuf) {
            parts.push({ type: "Literal", value: litBuf, text: src.slice(litStart, sqStart) });
            litBuf = "";
          }
          parts.push({ type: "SingleQuoted", value, text: src.slice(sqStart, pos) });
          litStart = pos;
        }
        continue;
      }
      if (ch === CH_DQUOTE) {
        const dqStart = pos;
        quoted = true;
        pos++;
        this.pos = pos;
        this.readDoubleQuoted();
        pos = this.pos;
        text += this._dqText;
        if (this._dqHasExpansions)
          hasExpansions = true;
        if (bp) {
          if (litBuf) {
            parts.push({ type: "Literal", value: litBuf, text: src.slice(litStart, dqStart) });
            litBuf = "";
          }
          const dqText = src.slice(dqStart, pos);
          parts.push({
            type: "DoubleQuoted",
            text: dqText,
            parts: this._dqParts ?? [{ type: "Literal", value: this._dqText, text: src.slice(dqStart + 1, pos - 1) }]
          });
          litStart = pos;
        }
        continue;
      }
      if (ch === CH_DOLLAR) {
        const dollarStart = pos;
        this.pos = pos;
        this.readDollar();
        pos = this.pos;
        text += this._resultText;
        if (this._resultHasExpansion)
          hasExpansions = true;
        if (bp) {
          if (this._resultPart) {
            if (litBuf) {
              parts.push({ type: "Literal", value: litBuf, text: src.slice(litStart, dollarStart) });
              litBuf = "";
            }
            parts.push(this._resultPart);
            litStart = pos;
          } else {
            litBuf += this._resultText;
          }
        }
        continue;
      }
      if (ch === CH_BACKTICK) {
        const btStart = pos;
        this.pos = pos;
        this.readBacktickExpansion();
        pos = this.pos;
        text += this._resultText;
        hasExpansions = true;
        if (bp) {
          if (litBuf) {
            parts.push({ type: "Literal", value: litBuf, text: src.slice(litStart, btStart) });
            litBuf = "";
          }
          parts.push(this._resultPart);
          litStart = pos;
        }
        continue;
      }
      if (ch === CH_LBRACE) {
        const braceEnd = scanBraceExpansion(src, pos, len);
        if (braceEnd > 0) {
          const braceText = src.slice(pos, braceEnd);
          text += braceText;
          if (bp) {
            if (litBuf) {
              parts.push({ type: "Literal", value: litBuf, text: src.slice(litStart, pos) });
              litBuf = "";
            }
            parts.push({ type: "BraceExpansion", text: braceText });
            litStart = braceEnd;
          }
          pos = braceEnd;
          continue;
        }
        text += "{";
        if (bp)
          litBuf += "{";
        pos++;
        continue;
      }
      pos++;
    }
    if (bp && litBuf)
      parts.push({ type: "Literal", value: litBuf, text: src.slice(litStart, pos) });
    this.pos = pos;
    this._wordText = text;
    this._wordQuoted = quoted;
    this._wordHasExpansions = hasExpansions;
    if (bp) {
      this._wordParts = parts.length > 1 || parts.length === 1 && parts[0].type !== "Literal" ? parts : null;
    }
  }
  readInnerWordText() {
    const src = this.src;
    const len = src.length;
    let pos = this.pos;
    let text = "";
    const bp = this._buildParts;
    let parts;
    let litBuf = "";
    let litStart = 0;
    if (bp) {
      parts = [];
      litStart = pos;
    }
    while (pos < len) {
      const ch = src.charCodeAt(pos);
      if (ch === CH_BACKSLASH) {
        pos++;
        if (pos < len) {
          if (src.charCodeAt(pos) === CH_NL) {
            pos++;
          } else {
            const escaped = src[pos++];
            text += escaped;
            if (bp)
              litBuf += escaped;
          }
        }
        continue;
      }
      if (ch === CH_SQUOTE) {
        const sqStart = pos;
        pos++;
        const start = pos;
        while (pos < len && src.charCodeAt(pos) !== CH_SQUOTE)
          pos++;
        const value = src.slice(start, pos);
        text += value;
        if (pos < len)
          pos++;
        if (bp) {
          if (litBuf) {
            parts.push({ type: "Literal", value: litBuf, text: src.slice(litStart, sqStart) });
            litBuf = "";
          }
          parts.push({ type: "SingleQuoted", value, text: src.slice(sqStart, pos) });
          litStart = pos;
        }
        continue;
      }
      if (ch === CH_DQUOTE) {
        const dqStart = pos;
        pos++;
        this.pos = pos;
        this.readDoubleQuoted();
        pos = this.pos;
        text += this._dqText;
        if (bp) {
          if (litBuf) {
            parts.push({ type: "Literal", value: litBuf, text: src.slice(litStart, dqStart) });
            litBuf = "";
          }
          const dqText = src.slice(dqStart, pos);
          parts.push({
            type: "DoubleQuoted",
            text: dqText,
            parts: this._dqParts ?? [{ type: "Literal", value: this._dqText, text: src.slice(dqStart + 1, pos - 1) }]
          });
          litStart = pos;
        }
        continue;
      }
      if (ch === CH_DOLLAR) {
        const dollarStart = pos;
        this.pos = pos;
        this.readDollar();
        pos = this.pos;
        text += this._resultText;
        if (bp) {
          if (this._resultPart) {
            if (litBuf) {
              parts.push({ type: "Literal", value: litBuf, text: src.slice(litStart, dollarStart) });
              litBuf = "";
            }
            parts.push(this._resultPart);
            litStart = pos;
          } else {
            litBuf += this._resultText;
          }
        }
        continue;
      }
      if (ch === CH_BACKTICK) {
        const btStart = pos;
        this.pos = pos;
        this.readBacktickExpansion();
        pos = this.pos;
        text += this._resultText;
        if (bp) {
          if (litBuf) {
            parts.push({ type: "Literal", value: litBuf, text: src.slice(litStart, btStart) });
            litBuf = "";
          }
          parts.push(this._resultPart);
          litStart = pos;
        }
        continue;
      }
      text += src[pos];
      if (bp)
        litBuf += src[pos];
      pos++;
    }
    if (bp && litBuf)
      parts.push({ type: "Literal", value: litBuf, text: src.slice(litStart, pos) });
    this.pos = pos;
    this._wordText = text;
    this._wordQuoted = false;
    this._wordHasExpansions = false;
    if (bp) {
      this._wordParts = parts.length > 1 || parts.length === 1 && parts[0].type !== "Literal" ? parts : null;
    }
  }
  parseSubFieldWord(s) {
    if (!s)
      return new WordImpl("", 0, 0);
    const savedSrc = this.src;
    const savedPos = this.pos;
    const savedText = this._wordText;
    const savedParts = this._wordParts;
    const savedQuoted = this._wordQuoted;
    this.src = s;
    this.pos = 0;
    this.readInnerWordText();
    const word = new WordImpl(this._wordText, 0, 0);
    if (this._buildParts && this._wordParts) {
      word.parts = this._wordParts;
    }
    this.src = savedSrc;
    this.pos = savedPos;
    this._wordText = savedText;
    this._wordParts = savedParts;
    this._wordQuoted = savedQuoted;
    return word;
  }
  skipSQ() {
    while (this.pos < this.src.length && this.src.charCodeAt(this.pos) !== CH_SQUOTE)
      this.pos++;
    if (this.pos < this.src.length)
      this.pos++;
  }
  skipDQ() {
    const src = this.src;
    const len = src.length;
    while (this.pos < len) {
      const ch = src.charCodeAt(this.pos);
      if (ch === CH_DQUOTE) {
        this.pos++;
        return;
      }
      if (ch === CH_BACKSLASH) {
        this.pos += 2;
        continue;
      }
      if (ch === CH_DOLLAR && this.pos + 1 < len) {
        const next = src.charCodeAt(this.pos + 1);
        if (next === CH_LPAREN) {
          this.pos += 2;
          this.extractBalanced();
          continue;
        }
        if (next === CH_LBRACE) {
          this.pos += 2;
          let d = 1;
          while (this.pos < len && d > 0) {
            const c = src.charCodeAt(this.pos);
            if (c === CH_RBRACE) {
              if (--d === 0) {
                this.pos++;
                break;
              }
            } else if (c === CH_LBRACE && this.pos > 0 && src.charCodeAt(this.pos - 1) === CH_DOLLAR)
              d++;
            else if (c === CH_BACKSLASH) {
              this.pos++;
            } else if (c === CH_SQUOTE) {
              this.pos++;
              this.skipSQ();
              continue;
            } else if (c === CH_DQUOTE) {
              this.pos++;
              this.skipDQ();
              continue;
            }
            this.pos++;
          }
          continue;
        }
      }
      if (ch === CH_BACKTICK) {
        this.pos++;
        while (this.pos < len && src.charCodeAt(this.pos) !== CH_BACKTICK) {
          if (src.charCodeAt(this.pos) === CH_BACKSLASH)
            this.pos++;
          this.pos++;
        }
        if (this.pos < len)
          this.pos++;
        continue;
      }
      this.pos++;
    }
  }
  skipSpacesAndTabs() {
    const src = this.src;
    const len = src.length;
    while (this.pos < len) {
      const ch = src.charCodeAt(this.pos);
      if (ch === CH_SPACE || ch === CH_TAB)
        this.pos++;
      else if (ch === CH_BACKSLASH && this.pos + 1 < len && src.charCodeAt(this.pos + 1) === CH_NL)
        this.pos += 2;
      else
        break;
    }
  }
  readDoubleQuoted() {
    const src = this.src;
    const len = src.length;
    const contentStart = this.pos;
    let hasExpansions = false;
    const bp = this._buildParts;
    if (!bp) {
      let p = this.pos;
      while (p < len) {
        const c = src.charCodeAt(p);
        if (c === CH_DQUOTE) {
          this._dqText = src.slice(contentStart, p);
          this.pos = p + 1;
          this._dqHasExpansions = false;
          this._dqParts = null;
          return;
        }
        if (c === CH_DOLLAR || c === CH_BACKTICK || c === CH_BACKSLASH)
          break;
        p++;
      }
    }
    let text = "";
    let parts = null;
    let litBuf = "";
    let litStart = bp ? this.pos : 0;
    while (this.pos < len && src.charCodeAt(this.pos) !== CH_DQUOTE) {
      const runStart = this.pos;
      while (this.pos < len) {
        const c = src.charCodeAt(this.pos);
        if (c === CH_DQUOTE || c === CH_BACKSLASH || c === CH_DOLLAR || c === CH_BACKTICK)
          break;
        this.pos++;
      }
      if (this.pos > runStart) {
        const chunk = src.slice(runStart, this.pos);
        text += chunk;
        if (bp)
          litBuf += chunk;
      }
      if (this.pos >= len || src.charCodeAt(this.pos) === CH_DQUOTE)
        break;
      const ch = src.charCodeAt(this.pos);
      if (ch === CH_BACKSLASH) {
        this.pos++;
        if (this.pos < len) {
          const next = src.charCodeAt(this.pos);
          if (next === CH_NL) {
            this.pos++;
            continue;
          }
          if (next === CH_DOLLAR || next === CH_BACKTICK || next === CH_DQUOTE || next === CH_BACKSLASH) {
            const c = src[this.pos];
            text += c;
            if (bp)
              litBuf += c;
          } else {
            const pair = "\\" + src[this.pos];
            text += pair;
            if (bp)
              litBuf += pair;
          }
          this.pos++;
        }
        continue;
      }
      if (ch === CH_DOLLAR) {
        if (this.pos + 1 < len && src.charCodeAt(this.pos + 1) === CH_DQUOTE) {
          text += "$";
          if (bp)
            litBuf += "$";
          this.pos++;
          continue;
        }
        const expStart = this.pos;
        this.readDollar();
        text += this._resultText;
        if (this._resultHasExpansion)
          hasExpansions = true;
        if (bp) {
          const rp = this._resultPart;
          if (rp && isDQChild(rp)) {
            if (!parts)
              parts = [];
            if (litBuf) {
              parts.push({ type: "Literal", value: litBuf, text: src.slice(litStart, expStart) });
              litBuf = "";
            }
            parts.push(rp);
            litStart = this.pos;
          } else {
            litBuf += this._resultText;
          }
        }
        continue;
      }
      if (ch === CH_BACKTICK) {
        const btStart = this.pos;
        this.readBacktickExpansion();
        text += this._resultText;
        hasExpansions = true;
        if (bp && this._resultPart && isDQChild(this._resultPart)) {
          if (!parts)
            parts = [];
          if (litBuf) {
            parts.push({ type: "Literal", value: litBuf, text: src.slice(litStart, btStart) });
            litBuf = "";
          }
          parts.push(this._resultPart);
          litStart = this.pos;
        }
        continue;
      }
    }
    if (bp && parts && litBuf)
      parts.push({ type: "Literal", value: litBuf, text: src.slice(litStart, this.pos) });
    if (this.pos < len)
      this.pos++;
    else
      this.errors.push({ message: "unterminated double quote", pos: contentStart - 1 });
    this._dqText = text;
    this._dqHasExpansions = hasExpansions;
    this._dqParts = parts;
  }
  readDollar() {
    const dollarPos = this.pos;
    this.pos++;
    const src = this.src;
    const len = src.length;
    if (this.pos >= len) {
      this._resultText = "$";
      this._resultHasExpansion = false;
      this._resultPart = undefined;
      return;
    }
    const ch = src.charCodeAt(this.pos);
    if (ch === CH_LPAREN) {
      if (this.pos + 1 < len && src.charCodeAt(this.pos + 1) === CH_LPAREN) {
        this.readArithmeticExpansion();
        return;
      }
      this.readCommandSubstitution();
      return;
    }
    if (ch === CH_LBRACE) {
      const after = this.pos + 1 < len ? src.charCodeAt(this.pos + 1) : 0;
      if (after === CH_SPACE || after === CH_TAB || after === CH_NL) {
        this.readBraceCommandSubstitution();
        return;
      }
      if (after === CH_PIPE) {
        this.readValueSubstitution();
        return;
      }
      this.readParameterExpansion();
      return;
    }
    if (ch === CH_SQUOTE) {
      this.pos++;
      const value = this.readAnsiCQuoted();
      this._resultText = value;
      this._resultHasExpansion = false;
      this._resultPart = this._buildParts ? { type: "AnsiCQuoted", text: src.slice(dollarPos, this.pos), value } : undefined;
      return;
    }
    if (ch === CH_DQUOTE) {
      this.pos++;
      this.readDoubleQuoted();
      this._resultText = this._dqText;
      this._resultHasExpansion = this._dqHasExpansions;
      if (this._buildParts) {
        const text = src.slice(dollarPos, this.pos);
        this._resultPart = {
          type: "LocaleString",
          text,
          parts: this._dqParts ?? [
            { type: "Literal", value: this._dqText, text: src.slice(dollarPos + 2, this.pos - 1) }
          ]
        };
      } else {
        this._resultPart = undefined;
      }
      return;
    }
    if (ch === CH_AT || ch === CH_STAR || ch === CH_HASH || ch === CH_QUESTION || ch === CH_DASH || ch === CH_DOLLAR || ch === CH_BANG) {
      this.pos++;
      const text = src.slice(this.pos - 2, this.pos);
      this._resultText = text;
      this._resultHasExpansion = false;
      this._resultPart = this._buildParts ? { type: "SimpleExpansion", text } : undefined;
      return;
    }
    if (ch >= CH_0 && ch <= CH_9) {
      this.pos++;
      const text = src.slice(this.pos - 2, this.pos);
      this._resultText = text;
      this._resultHasExpansion = false;
      this._resultPart = this._buildParts ? { type: "SimpleExpansion", text } : undefined;
      return;
    }
    if (ch < 128 && isIdChar[ch] & 1) {
      const dollarPos = this.pos - 1;
      while (this.pos < len) {
        const c = src.charCodeAt(this.pos);
        if (c < 128 && isIdChar[c] & 2)
          this.pos++;
        else
          break;
      }
      const text = src.slice(dollarPos, this.pos);
      this._resultText = text;
      this._resultHasExpansion = false;
      this._resultPart = this._buildParts ? { type: "SimpleExpansion", text } : undefined;
      return;
    }
    this._resultText = "$";
    this._resultHasExpansion = false;
    this._resultPart = undefined;
  }
  scanArithmeticBody() {
    this.pos += 2;
    let depth = 1;
    const src = this.src;
    const len = src.length;
    const start = this.pos;
    while (this.pos < len && depth > 0) {
      const c = src.charCodeAt(this.pos);
      if (c === CH_LPAREN && this.pos + 1 < len && src.charCodeAt(this.pos + 1) === CH_LPAREN) {
        depth++;
        this.pos += 2;
      } else if (c === CH_RPAREN && this.pos + 1 < len && src.charCodeAt(this.pos + 1) === CH_RPAREN) {
        if (--depth === 0) {
          this.pos += 2;
          break;
        }
        this.pos += 2;
      } else {
        this.pos++;
      }
    }
    return src.slice(start, this.pos - 2);
  }
  readArithmeticExpansion() {
    const body = this.scanArithmeticBody();
    const text = "$((" + body + "))";
    this._resultText = text;
    this._resultHasExpansion = false;
    if (this._buildParts) {
      const expr = parseArithmeticExpression(body) ?? undefined;
      this._resultPart = { type: "ArithmeticExpansion", text, expression: expr };
    } else {
      this._resultPart = undefined;
    }
  }
  readArithmeticCommand(out, tokenStart) {
    const body = this.scanArithmeticBody();
    setToken(out, Token.ArithCmd, body, tokenStart, this.pos);
  }
  readCommandSubstitution() {
    const dollarPos = this.pos - 1;
    this.pos++;
    this.extractBalanced();
    const text = this.src.slice(dollarPos, this.pos);
    this._resultText = text;
    this._resultHasExpansion = true;
    if (this._buildParts) {
      const inner = text.slice(2, -1);
      this._resultPart = { type: "CommandExpansion", text, script: undefined, inner };
      this.collectedExpansions.push({ inner, _part: this._resultPart });
    } else {
      this._resultPart = undefined;
    }
  }
  readBraceCommandSubstitution() {
    this.readBraceSubstitution("${ ", 1);
  }
  readValueSubstitution() {
    this.readBraceSubstitution("${| ", 2);
  }
  readBraceSubstitution(prefix, skip) {
    this.pos += skip;
    const src = this.src;
    const len = src.length;
    let depth = 1;
    const start = this.pos;
    while (this.pos < len) {
      const c = src.charCodeAt(this.pos);
      if (c === CH_LBRACE)
        depth++;
      else if (c === CH_RBRACE) {
        if (--depth === 0) {
          this.pos++;
          break;
        }
      } else if (c === CH_SQUOTE) {
        this.pos++;
        this.skipSQ();
        continue;
      } else if (c === CH_DQUOTE) {
        this.pos++;
        this.skipDQ();
        continue;
      } else if (c === CH_BACKSLASH)
        this.pos++;
      this.pos++;
    }
    const inner = src.slice(start, this.pos - 1).trim();
    const text = prefix + inner + " }";
    this._resultText = text;
    this._resultHasExpansion = true;
    if (this._buildParts) {
      this._resultPart = { type: "CommandExpansion", text, script: undefined, inner };
      this.collectedExpansions.push({ inner, _part: this._resultPart });
    } else {
      this._resultPart = undefined;
    }
  }
  readBacktickExpansion() {
    this.pos++;
    const src = this.src;
    const len = src.length;
    let inner = "";
    const start = this.pos;
    let hasEscapes = false;
    while (this.pos < len && src.charCodeAt(this.pos) !== CH_BACKTICK) {
      if (src.charCodeAt(this.pos) === CH_BACKSLASH) {
        hasEscapes = true;
        break;
      }
      this.pos++;
    }
    if (!hasEscapes) {
      inner = src.slice(start, this.pos);
    } else {
      inner = src.slice(start, this.pos);
      while (this.pos < len && src.charCodeAt(this.pos) !== CH_BACKTICK) {
        if (src.charCodeAt(this.pos) === CH_BACKSLASH) {
          this.pos++;
          if (this.pos < len) {
            const c = src.charCodeAt(this.pos);
            if (c === CH_DOLLAR || c === CH_BACKTICK || c === CH_BACKSLASH) {
              inner += src[this.pos];
            } else {
              inner += "\\" + src[this.pos];
            }
            this.pos++;
          }
        } else {
          const runStart = this.pos;
          while (this.pos < len) {
            const c = src.charCodeAt(this.pos);
            if (c === CH_BACKTICK || c === CH_BACKSLASH)
              break;
            this.pos++;
          }
          inner += src.slice(runStart, this.pos);
        }
      }
    }
    if (this.pos < len)
      this.pos++;
    else
      this.errors.push({ message: "unterminated backtick", pos: start - 1 });
    const text = src.slice(start - 1, this.pos);
    this._resultText = inner;
    this._resultHasExpansion = true;
    if (this._buildParts) {
      this._resultPart = { type: "CommandExpansion", text, script: undefined, inner };
      this.collectedExpansions.push({ inner, _part: this._resultPart });
    } else {
      this._resultPart = undefined;
    }
  }
  readParameterExpansion() {
    const src = this.src;
    const len = src.length;
    const start = this.pos;
    this.pos++;
    let depth = 1;
    while (this.pos < len && depth > 0) {
      const ch = src.charCodeAt(this.pos);
      if (ch === CH_LBRACE && this.pos > 0 && src.charCodeAt(this.pos - 1) === CH_DOLLAR)
        depth++;
      else if (ch === CH_RBRACE) {
        if (--depth === 0) {
          this.pos++;
          break;
        }
      } else if (ch === CH_BACKSLASH) {
        this.pos++;
      } else if (ch === CH_SQUOTE) {
        this.pos++;
        this.skipSQ();
        continue;
      } else if (ch === CH_DQUOTE) {
        this.pos++;
        this.skipDQ();
        continue;
      }
      this.pos++;
    }
    const text = src.slice(start - 1, this.pos);
    this._resultText = text;
    this._resultHasExpansion = false;
    if (this._buildParts) {
      const inner = src.slice(start + 1, this.pos - 1);
      this._resultPart = this.parseParamInner(text, inner);
    } else {
      this._resultPart = undefined;
    }
  }
  parseParamInner(text, inner) {
    const result = {
      type: "ParameterExpansion",
      text,
      parameter: "",
      index: undefined,
      indirect: undefined,
      length: undefined,
      operator: undefined,
      operand: undefined,
      slice: undefined,
      replace: undefined
    };
    const ilen = inner.length;
    if (ilen === 0)
      return result;
    let i = 0;
    if (inner.charCodeAt(0) === CH_BANG) {
      result.indirect = true;
      i = 1;
    }
    if (!result.indirect && inner.charCodeAt(0) === CH_HASH) {
      if (ilen === 1) {
        result.parameter = "#";
        return result;
      }
      if (inner.charCodeAt(1) === CH_HASH) {
        result.parameter = "#";
        i = 1;
      } else {
        const tryI = this.scanParamName(inner, 1);
        if (tryI > 1) {
          let endI = tryI;
          if (endI < ilen && inner.charCodeAt(endI) === CH_LBRACKET) {
            const closeB = this.findCloseBracket(inner, endI + 1);
            if (closeB !== -1)
              endI = closeB + 1;
          }
          if (endI >= ilen) {
            result.length = true;
            result.parameter = inner.slice(1, tryI);
            if (tryI < ilen && inner.charCodeAt(tryI) === CH_LBRACKET) {
              const closeB = this.findCloseBracket(inner, tryI + 1);
              if (closeB !== -1)
                result.index = inner.slice(tryI + 1, closeB);
            }
            return result;
          }
        }
        result.parameter = "#";
        i = 1;
      }
    }
    if (!result.parameter) {
      const nameStart = i;
      i = this.scanParamName(inner, i);
      result.parameter = inner.slice(nameStart, i);
    }
    if (i < ilen && inner.charCodeAt(i) === CH_LBRACKET) {
      const closeB = this.findCloseBracket(inner, i + 1);
      if (closeB !== -1) {
        result.index = inner.slice(i + 1, closeB);
        i = closeB + 1;
      }
    }
    if (i >= ilen)
      return result;
    const opChar = inner.charCodeAt(i);
    if (opChar === CH_COLON) {
      if (i + 1 < ilen) {
        const nc = inner.charCodeAt(i + 1);
        if (nc === CH_DASH || nc === CH_EQ || nc === CH_PLUS || nc === CH_QUESTION) {
          result.operator = inner.slice(i, i + 2);
          result.operand = this.parseSubFieldWord(inner.slice(i + 2));
          return result;
        }
      }
      i++;
      const sliceRest = inner.slice(i);
      const colonIdx = findUnnested(sliceRest, CH_COLON);
      if (colonIdx === -1) {
        result.slice = { offset: this.parseSubFieldWord(sliceRest), length: undefined };
      } else {
        result.slice = {
          offset: this.parseSubFieldWord(sliceRest.slice(0, colonIdx)),
          length: this.parseSubFieldWord(sliceRest.slice(colonIdx + 1))
        };
      }
      return result;
    }
    if (opChar === CH_DASH || opChar === CH_EQ || opChar === CH_PLUS || opChar === CH_QUESTION) {
      result.operator = inner[i];
      result.operand = this.parseSubFieldWord(inner.slice(i + 1));
      return result;
    }
    if (opChar === CH_HASH) {
      if (i + 1 < ilen && inner.charCodeAt(i + 1) === CH_HASH) {
        result.operator = "##";
        result.operand = this.parseSubFieldWord(inner.slice(i + 2));
      } else {
        result.operator = "#";
        result.operand = this.parseSubFieldWord(inner.slice(i + 1));
      }
      return result;
    }
    if (opChar === CH_PERCENT) {
      if (i + 1 < ilen && inner.charCodeAt(i + 1) === CH_PERCENT) {
        result.operator = "%%";
        result.operand = this.parseSubFieldWord(inner.slice(i + 2));
      } else {
        result.operator = "%";
        result.operand = this.parseSubFieldWord(inner.slice(i + 1));
      }
      return result;
    }
    if (opChar === CH_SLASH) {
      i++;
      let replOp = "/";
      if (i < ilen) {
        const nc = inner.charCodeAt(i);
        if (nc === CH_SLASH) {
          replOp = "//";
          i++;
        } else if (nc === CH_HASH) {
          replOp = "/#";
          i++;
        } else if (nc === CH_PERCENT) {
          replOp = "/%";
          i++;
        }
      }
      result.operator = replOp;
      const rest = inner.slice(i);
      const sepIdx = findUnnested(rest, CH_SLASH);
      if (sepIdx === -1) {
        result.replace = {
          pattern: this.parseSubFieldWord(rest),
          replacement: new WordImpl("", 0, 0)
        };
      } else {
        result.replace = {
          pattern: this.parseSubFieldWord(rest.slice(0, sepIdx)),
          replacement: this.parseSubFieldWord(rest.slice(sepIdx + 1))
        };
      }
      return result;
    }
    if (opChar === CH_CARET) {
      if (i + 1 < ilen && inner.charCodeAt(i + 1) === CH_CARET) {
        result.operator = "^^";
        const rest = inner.slice(i + 2);
        if (rest)
          result.operand = this.parseSubFieldWord(rest);
      } else {
        result.operator = "^";
        const rest = inner.slice(i + 1);
        if (rest)
          result.operand = this.parseSubFieldWord(rest);
      }
      return result;
    }
    if (opChar === CH_COMMA) {
      if (i + 1 < ilen && inner.charCodeAt(i + 1) === CH_COMMA) {
        result.operator = ",,";
        const rest = inner.slice(i + 2);
        if (rest)
          result.operand = this.parseSubFieldWord(rest);
      } else {
        result.operator = ",";
        const rest = inner.slice(i + 1);
        if (rest)
          result.operand = this.parseSubFieldWord(rest);
      }
      return result;
    }
    if (opChar === CH_AT) {
      result.operator = "@";
      result.operand = this.parseSubFieldWord(inner.slice(i + 1));
      return result;
    }
    result.operator = inner.slice(i);
    return result;
  }
  scanParamName(s, start) {
    let i = start;
    if (i >= s.length)
      return i;
    const c = s.charCodeAt(i);
    if (c === CH_AT || c === CH_STAR || c === CH_HASH || c === CH_QUESTION || c === CH_DASH || c === CH_DOLLAR || c === CH_BANG) {
      return i + 1;
    }
    if (c >= CH_0 && c <= CH_9) {
      while (i < s.length && s.charCodeAt(i) >= CH_0 && s.charCodeAt(i) <= CH_9)
        i++;
      return i;
    }
    if (c >= CH_a && c <= CH_z || c >= CH_A && c <= CH_Z || c === CH_UNDERSCORE) {
      i++;
      while (i < s.length) {
        const ch = s.charCodeAt(i);
        if (ch >= CH_a && ch <= CH_z || ch >= CH_A && ch <= CH_Z || ch >= CH_0 && ch <= CH_9 || ch === CH_UNDERSCORE)
          i++;
        else
          break;
      }
    }
    return i;
  }
  findCloseBracket(s, start) {
    let depth = 1;
    for (let i = start;i < s.length; i++) {
      const c = s.charCodeAt(i);
      if (c === CH_LBRACKET)
        depth++;
      else if (c === CH_RBRACKET) {
        if (--depth === 0)
          return i;
      }
    }
    return -1;
  }
  readAnsiCQuoted() {
    const src = this.src;
    const len = src.length;
    let text = "";
    while (this.pos < len && src.charCodeAt(this.pos) !== CH_SQUOTE) {
      if (src.charCodeAt(this.pos) === CH_BACKSLASH && this.pos + 1 < len) {
        this.pos++;
        const ch = src[this.pos];
        switch (ch) {
          case "n":
            text += `
`;
            break;
          case "t":
            text += "\t";
            break;
          case "r":
            text += "\r";
            break;
          case "\\":
            text += "\\";
            break;
          case "'":
            text += "'";
            break;
          case '"':
            text += '"';
            break;
          case "a":
            text += "\x07";
            break;
          case "b":
            text += "\b";
            break;
          case "e":
          case "E":
            text += "\x1B";
            break;
          case "f":
            text += "\f";
            break;
          case "v":
            text += "\v";
            break;
          default:
            text += "\\" + ch;
            break;
        }
        this.pos++;
      } else {
        const runStart = this.pos;
        while (this.pos < len) {
          const c = src.charCodeAt(this.pos);
          if (c === CH_SQUOTE || c === CH_BACKSLASH)
            break;
          this.pos++;
        }
        text += src.slice(runStart, this.pos);
      }
    }
    if (this.pos < len)
      this.pos++;
    return text;
  }
  extractBalanced() {
    const src = this.src;
    const len = src.length;
    let depth = 1;
    const start = this.pos;
    while (this.pos < len && depth > 0) {
      const c = src.charCodeAt(this.pos);
      if (c === CH_RPAREN) {
        depth--;
        if (depth === 0) {
          const result = src.slice(start, this.pos);
          this.pos++;
          return result;
        }
        this.pos++;
      } else if (c === CH_LPAREN || c === CH_BACKSLASH || c === CH_SQUOTE || c === CH_DQUOTE || c === CH_BACKTICK) {
        break;
      } else if (c === 99 && (this.pos === start || src.charCodeAt(this.pos - 1) < 128 && charType[src.charCodeAt(this.pos - 1)] !== 0) && this.pos + 3 < len && src.charCodeAt(this.pos + 1) === 97 && src.charCodeAt(this.pos + 2) === 115 && src.charCodeAt(this.pos + 3) === 101 && (this.pos + 4 >= len || src.charCodeAt(this.pos + 4) < 128 && charType[src.charCodeAt(this.pos + 4)] & 1)) {
        break;
      } else {
        this.pos++;
      }
    }
    if (depth === 0)
      return src.slice(start, this.pos);
    let caseDepth = 0;
    while (this.pos < len && depth > 0) {
      const ch = src.charCodeAt(this.pos);
      if (ch === CH_LPAREN) {
        depth++;
        this.pos++;
      } else if (ch === CH_RPAREN) {
        if (caseDepth > 0) {
          this.pos++;
        } else {
          depth--;
          if (depth === 0) {
            const result = src.slice(start, this.pos);
            this.pos++;
            return result;
          }
          this.pos++;
        }
      } else if (ch === CH_BACKSLASH) {
        this.pos++;
        if (this.pos < len)
          this.pos++;
      } else if (ch === CH_SQUOTE) {
        this.pos++;
        this.skipSQ();
      } else if (ch === CH_DQUOTE) {
        this.pos++;
        this.skipDQ();
      } else if (ch === CH_BACKTICK) {
        this.pos++;
        while (this.pos < len && src.charCodeAt(this.pos) !== CH_BACKTICK) {
          if (src.charCodeAt(this.pos) === CH_BACKSLASH)
            this.pos++;
          if (this.pos < len)
            this.pos++;
        }
        if (this.pos < len)
          this.pos++;
      } else {
        const wStart = this.pos;
        while (this.pos < len) {
          const wc = src.charCodeAt(this.pos);
          if (wc < 128 && charType[wc])
            break;
          this.pos++;
        }
        if (this.pos > wStart) {
          const wLen = this.pos - wStart;
          if (wLen === 4) {
            const c0 = src.charCodeAt(wStart);
            if (c0 === 99 && src.charCodeAt(wStart + 1) === 97 && src.charCodeAt(wStart + 2) === 115 && src.charCodeAt(wStart + 3) === 101) {
              caseDepth++;
            } else if (c0 === 101 && src.charCodeAt(wStart + 1) === 115 && src.charCodeAt(wStart + 2) === 97 && src.charCodeAt(wStart + 3) === 99 && caseDepth > 0) {
              caseDepth--;
            }
          }
        } else {
          this.pos++;
        }
      }
    }
    return src.slice(start, this.pos);
  }
}

// plugins/workflow-agents/hooks/guards/gate-card-core.ts
import { createHash } from "crypto";
import { closeSync, lstatSync, mkdtempSync, openSync, readFileSync, readSync, realpathSync, rmSync, statSync } from "fs";
import { homedir, tmpdir } from "os";
import { dirname, extname, join, resolve as pathResolve, sep } from "path";

// plugins/workflow-agents/hooks/node_modules/unbash/dist/parts.js
function computeWordParts(source, word) {
  const lexer = new Lexer(source);
  let parts;
  if (word.text.includes(`
`) && word.pos > 0) {
    parts = lexer.buildHereDocParts(word.pos, word.end);
  } else {
    parts = lexer.buildWordParts(word.pos);
  }
  if (!parts)
    return;
  for (const exp of lexer.getCollectedExpansions()) {
    resolveExpansion(exp);
  }
  return parts;
}
function resolveExpansion(e) {
  if (e.inner !== undefined && e._part) {
    e._part.script = parse(e.inner);
    e._part.inner = undefined;
    e._part = undefined;
    e.inner = undefined;
  }
}

// plugins/workflow-agents/hooks/node_modules/unbash/dist/parser.js
WordImpl._resolve = computeWordParts;

class ArithmeticCommandImpl {
  type = "ArithmeticCommand";
  pos;
  end;
  body;
  #expression = null;
  constructor(pos, end, body) {
    this.pos = pos;
    this.end = end;
    this.body = body;
  }
  get expression() {
    if (this.#expression === null) {
      this.#expression = parseArithmeticExpression(this.body, this.pos + 2) ?? undefined;
    }
    return this.#expression;
  }
  set expression(v) {
    this.#expression = v ?? undefined;
  }
}

class ArithmeticForImpl {
  type = "ArithmeticFor";
  pos;
  end;
  body;
  #initStr;
  #testStr;
  #updateStr;
  #initPos;
  #testPos;
  #updatePos;
  #initialize = null;
  #test = null;
  #update = null;
  constructor(pos, end, body, initStr, testStr, updateStr, initPos, testPos, updatePos) {
    this.pos = pos;
    this.end = end;
    this.body = body;
    this.#initStr = initStr;
    this.#testStr = testStr;
    this.#updateStr = updateStr;
    this.#initPos = initPos;
    this.#testPos = testPos;
    this.#updatePos = updatePos;
  }
  get initialize() {
    if (this.#initialize === null) {
      if (this.#initStr) {
        const expr = parseArithmeticExpression(this.#initStr);
        if (expr)
          offsetArith(expr, this.#initPos);
        this.#initialize = expr ?? undefined;
      } else {
        this.#initialize = undefined;
      }
    }
    return this.#initialize;
  }
  set initialize(v) {
    this.#initialize = v ?? undefined;
  }
  get test() {
    if (this.#test === null) {
      if (this.#testStr) {
        const expr = parseArithmeticExpression(this.#testStr);
        if (expr)
          offsetArith(expr, this.#testPos);
        this.#test = expr ?? undefined;
      } else {
        this.#test = undefined;
      }
    }
    return this.#test;
  }
  set test(v) {
    this.#test = v ?? undefined;
  }
  get update() {
    if (this.#update === null) {
      if (this.#updateStr) {
        const expr = parseArithmeticExpression(this.#updateStr);
        if (expr)
          offsetArith(expr, this.#updatePos);
        this.#update = expr ?? undefined;
      } else {
        this.#update = undefined;
      }
    }
    return this.#update;
  }
  set update(v) {
    this.#update = v ?? undefined;
  }
}
var CASE_TERMINATORS = {
  [Token.DoubleSemi]: ";;",
  [Token.SemiAmp]: ";&",
  [Token.DoubleSemiAmp]: ";;&"
};
var REDIRECT_OPS = {
  ">": ">",
  ">>": ">>",
  "<": "<",
  "<<": "<<",
  "<<-": "<<-",
  "<<<": "<<<",
  "<>": "<>",
  "<&": "<&",
  ">&": ">&",
  ">|": ">|",
  "&>": "&>",
  "&>>": "&>>"
};
function offsetArith(node, base) {
  node.pos += base;
  node.end += base;
  switch (node.type) {
    case "ArithmeticBinary":
      offsetArith(node.left, base);
      offsetArith(node.right, base);
      break;
    case "ArithmeticUnary":
      offsetArith(node.operand, base);
      break;
    case "ArithmeticTernary":
      offsetArith(node.test, base);
      offsetArith(node.consequent, base);
      offsetArith(node.alternate, base);
      break;
    case "ArithmeticGroup":
      offsetArith(node.expression, base);
      break;
  }
}
var listTerminators = new Uint8Array(37);
listTerminators[Token.EOF] = 1;
listTerminators[Token.RParen] = 1;
listTerminators[Token.RBrace] = 1;
listTerminators[Token.Then] = 1;
listTerminators[Token.Else] = 1;
listTerminators[Token.Elif] = 1;
listTerminators[Token.Fi] = 1;
listTerminators[Token.Do] = 1;
listTerminators[Token.Done] = 1;
listTerminators[Token.Esac] = 1;
listTerminators[Token.DoubleSemi] = 1;
listTerminators[Token.SemiAmp] = 1;
listTerminators[Token.DoubleSemiAmp] = 1;
var commandStarts = new Uint8Array(37);
commandStarts[Token.Word] = 1;
commandStarts[Token.Assignment] = 1;
commandStarts[Token.Bang] = 1;
commandStarts[Token.LParen] = 1;
commandStarts[Token.LBrace] = 1;
commandStarts[Token.DblLBracket] = 1;
commandStarts[Token.If] = 1;
commandStarts[Token.For] = 1;
commandStarts[Token.While] = 1;
commandStarts[Token.Until] = 1;
commandStarts[Token.Case] = 1;
commandStarts[Token.Function] = 1;
commandStarts[Token.Select] = 1;
commandStarts[Token.ArithCmd] = 1;
commandStarts[Token.Coproc] = 1;
commandStarts[Token.Redirect] = 1;
var UNARY_TEST_OPS = {
  "-a": 1,
  "-b": 1,
  "-c": 1,
  "-d": 1,
  "-e": 1,
  "-f": 1,
  "-g": 1,
  "-h": 1,
  "-k": 1,
  "-p": 1,
  "-r": 1,
  "-s": 1,
  "-t": 1,
  "-u": 1,
  "-v": 1,
  "-w": 1,
  "-x": 1,
  "-z": 1,
  "-n": 1,
  "-N": 1,
  "-S": 1,
  "-L": 1,
  "-G": 1,
  "-O": 1,
  "-R": 1
};
var BINARY_TEST_OPS = {
  "==": 1,
  "!=": 1,
  "=~": 1,
  "=": 1,
  "-eq": 1,
  "-ne": 1,
  "-lt": 1,
  "-le": 1,
  "-gt": 1,
  "-ge": 1,
  "-nt": 1,
  "-ot": 1,
  "-ef": 1,
  "<": 1,
  ">": 1
};
var EMPTY_PREFIX = [];
var EMPTY_SUFFIX = [];
var EMPTY_REDIRECTS = [];
function parse(source) {
  const parser = new Parser(source);
  return parser.parse(source.length);
}

class Parser {
  tok;
  source;
  errors = [];
  _redirects = [];
  constructor(source) {
    this.tok = new Lexer(source);
    this.source = source;
  }
  parse(sourceLen) {
    let shebang;
    if (this.source.charCodeAt(0) === 35 && this.source.charCodeAt(1) === 33) {
      const nl = this.source.indexOf(`
`);
      shebang = nl === -1 ? this.source : this.source.slice(0, nl);
    }
    const commands = this.list();
    const lexerErrors = this.tok._errors;
    if (lexerErrors !== null) {
      for (let i = 0;i < lexerErrors.length; i++)
        this.errors.push(lexerErrors[i]);
    }
    const result = {
      type: "Script",
      pos: 0,
      end: sourceLen,
      shebang,
      commands,
      errors: this.errors.length > 0 ? this.errors : undefined
    };
    return result;
  }
  error(message, pos) {
    this.errors.push({ message, pos });
  }
  skipSemi() {
    if (this.tok.peek(LexContext.Normal).token === Token.Semi)
      this.tok.next(LexContext.Normal);
  }
  accept(token, ctx = LexContext.Normal) {
    if (this.tok.peek(ctx).token === token)
      return this.tok.next(ctx);
    return null;
  }
  acceptEnd(token, ctx = LexContext.Normal) {
    if (this.tok.peek(ctx).token === token)
      return this.tok.next(ctx).end;
    return -1;
  }
  skipNewlines(ctx = LexContext.Normal) {
    while (this.tok.peek(ctx).token === Token.Newline)
      this.tok.next(ctx);
  }
  makeStatement(command, redirects) {
    const end = redirects.length > 0 ? redirects[redirects.length - 1].end : command.end;
    return {
      type: "Statement",
      pos: command.pos,
      end,
      command,
      background: undefined,
      redirects
    };
  }
  list() {
    const commands = [];
    this.skipNewlines(LexContext.CommandStart);
    let t = this.tok.peek(LexContext.CommandStart).token;
    if (listTerminators[t] || !commandStarts[t])
      return commands;
    const first = this.andOr();
    if (first) {
      const redirects = this._redirects;
      this._redirects = [];
      commands.push(this.makeStatement(first, redirects));
    }
    for (;; ) {
      t = this.tok.peek(LexContext.Normal).token;
      if (t !== Token.Semi && t !== Token.Newline && t !== Token.Amp)
        break;
      const isBackground = t === Token.Amp;
      const sepEnd = this.tok.next(LexContext.Normal).end;
      if (isBackground) {
        const stmt = commands[commands.length - 1];
        stmt.background = true;
        stmt.end = sepEnd;
      }
      this.skipNewlines(LexContext.CommandStart);
      t = this.tok.peek(LexContext.CommandStart).token;
      if (listTerminators[t] || !commandStarts[t])
        break;
      const node = this.andOr();
      if (node) {
        const redirects = this._redirects;
        this._redirects = [];
        commands.push(this.makeStatement(node, redirects));
      }
    }
    return commands;
  }
  andOr() {
    const first = this.pipeline();
    if (!first)
      return null;
    let t = this.tok.peek(LexContext.Normal).token;
    if (t !== Token.And && t !== Token.Or)
      return first;
    let wrappedFirst = first;
    if (this._redirects.length > 0) {
      wrappedFirst = this.makeStatement(first, this._redirects);
      this._redirects = [];
    }
    const commands = [wrappedFirst];
    const operators = [];
    do {
      operators.push(this.tok.next(LexContext.Normal).token === Token.And ? "&&" : "||");
      this.skipNewlines(LexContext.CommandStart);
      const next = this.pipeline();
      if (!next)
        break;
      commands.push(next);
      t = this.tok.peek(LexContext.Normal).token;
    } while (t === Token.And || t === Token.Or);
    return {
      type: "AndOr",
      pos: first.pos,
      end: commands[commands.length - 1].end,
      commands,
      operators
    };
  }
  wrapCompoundRedirects(node) {
    const redirects = this._redirects;
    this._redirects = [];
    if (redirects.length === 0)
      return node;
    return this.makeStatement(node, redirects);
  }
  pipeline() {
    let time = false;
    let pipelinePos = 0;
    if (this.tok.peek(LexContext.CommandStart).token === Token.Word && this.tok.peek(LexContext.CommandStart).value === "time") {
      time = true;
      pipelinePos = this.tok.next(LexContext.CommandStart).pos;
      if (this.tok.peek(LexContext.CommandStart).token === Token.Word && this.tok.peek(LexContext.CommandStart).value === "-p")
        this.tok.next(LexContext.CommandStart);
    }
    const negated = this.tok.peek(LexContext.CommandStart).token === Token.Bang;
    if (negated) {
      if (!time)
        pipelinePos = this.tok.peek(LexContext.CommandStart).pos;
      this.tok.next(LexContext.CommandStart);
    }
    const first = this.command();
    if (!first) {
      if (time || negated) {
        const pipeline = {
          type: "Pipeline",
          pos: pipelinePos,
          end: pipelinePos,
          commands: [],
          negated: negated ? true : undefined,
          operators: [],
          time: time ? true : undefined
        };
        return pipeline;
      }
      return null;
    }
    if (!time && !negated)
      pipelinePos = first.pos;
    const commands = [first];
    const operators = [];
    let firstRedirects = this._redirects;
    this._redirects = [];
    while (this.tok.peek(LexContext.Normal).token === Token.Pipe) {
      if (commands.length === 1 && firstRedirects.length > 0) {
        commands[0] = this.makeStatement(first, firstRedirects);
        firstRedirects = [];
      }
      const pipeVal = this.tok.next(LexContext.Normal).value;
      operators.push(pipeVal === "|&" ? "|&" : "|");
      this.skipNewlines(LexContext.CommandStart);
      const cmd = this.command();
      if (cmd)
        commands.push(this.wrapCompoundRedirects(cmd));
    }
    if (commands.length === 1 && !negated && !time) {
      this._redirects = firstRedirects;
      return commands[0];
    }
    if (firstRedirects.length > 0) {
      commands[0] = this.makeStatement(first, firstRedirects);
    }
    const pipeline = {
      type: "Pipeline",
      pos: pipelinePos,
      end: commands[commands.length - 1].end,
      commands,
      negated: negated ? true : undefined,
      operators,
      time: time ? true : undefined
    };
    return pipeline;
  }
  command() {
    switch (this.tok.peek(LexContext.CommandStart).token) {
      case Token.LParen:
        return this.subshell();
      case Token.LBrace:
        return this.braceGroup();
      case Token.If:
        return this.ifClause();
      case Token.For:
        return this.forClause();
      case Token.While:
        return this.whileClause();
      case Token.Until:
        return this.untilClause();
      case Token.Case:
        return this.caseClause();
      case Token.Function:
        return this.functionDef();
      case Token.Select:
        return this.selectClause();
      case Token.DblLBracket:
        return this.testCommand();
      case Token.ArithCmd:
        return this.arithCommand();
      case Token.Coproc:
        return this.coprocCommand();
      case Token.Word:
      case Token.Assignment:
      case Token.Redirect:
        return this.simpleCommandOrFunction();
      default:
        return null;
    }
  }
  collectTrailingRedirects() {
    let redirects = [];
    while (this.tok.peek(LexContext.Normal).token === Token.Redirect) {
      redirects = this.collectRedirect(redirects, LexContext.Normal);
    }
    return redirects;
  }
  arithCommand() {
    const tok = this.tok.next(LexContext.CommandStart);
    this._redirects = this.collectTrailingRedirects();
    return new ArithmeticCommandImpl(tok.pos, tok.end, tok.value);
  }
  coprocCommand() {
    const startTok = this.tok.next(LexContext.CommandStart);
    const pos = startTok.pos;
    const startEnd = startTok.end;
    const t = this.tok.peek(LexContext.CommandStart);
    if (t.token !== Token.Word && t.token !== Token.Assignment && t.token !== Token.Redirect) {
      const body = this.pipeline() ?? {
        type: "Command",
        pos,
        end: startEnd,
        name: undefined,
        prefix: EMPTY_PREFIX,
        suffix: EMPTY_SUFFIX,
        redirects: EMPTY_REDIRECTS
      };
      const bodyRedirects = this._redirects;
      this._redirects = [];
      const redirects = this.collectTrailingRedirects();
      const allRedirects = [...bodyRedirects, ...redirects];
      const end = allRedirects.length > 0 ? allRedirects[allRedirects.length - 1].end : body.end;
      return { type: "Coproc", pos, end, name: undefined, body, redirects: allRedirects };
    }
    const tentativeWord = this.toWord(this.tok.next(LexContext.CommandStart));
    const body = this.pipeline();
    if (body === null) {
      const cmd = {
        type: "Command",
        pos: tentativeWord.pos,
        end: tentativeWord.end,
        name: tentativeWord,
        prefix: EMPTY_PREFIX,
        suffix: EMPTY_SUFFIX,
        redirects: EMPTY_REDIRECTS
      };
      const redirects = this.collectTrailingRedirects();
      const end = redirects.length > 0 ? redirects[redirects.length - 1].end : cmd.end;
      return { type: "Coproc", pos, end, name: undefined, body: cmd, redirects };
    }
    if (body.type === "Command") {
      const cmd = body;
      if (cmd.name) {
        cmd.suffix = [cmd.name, ...cmd.suffix];
      }
      cmd.name = tentativeWord;
      cmd.pos = tentativeWord.pos;
      const redirects = this.collectTrailingRedirects();
      const end = redirects.length > 0 ? redirects[redirects.length - 1].end : cmd.end;
      return { type: "Coproc", pos, end, name: undefined, body: cmd, redirects };
    }
    const bodyRedirects = this._redirects;
    this._redirects = [];
    const redirects = this.collectTrailingRedirects();
    const allRedirects = [...bodyRedirects, ...redirects];
    const end = allRedirects.length > 0 ? allRedirects[allRedirects.length - 1].end : body.end;
    return { type: "Coproc", pos, end, name: tentativeWord, body, redirects: allRedirects };
  }
  subshell() {
    const pos = this.tok.next(LexContext.CommandStart).pos;
    const commands = this.list();
    const closeEnd = this.acceptEnd(Token.RParen, LexContext.Normal);
    if (closeEnd < 0)
      this.error("expected ')' to close subshell", this.tok.getPos());
    const end = closeEnd >= 0 ? closeEnd : pos;
    this._redirects = this.collectTrailingRedirects();
    return { type: "Subshell", pos, end, body: this.makeCompoundList(commands) };
  }
  braceGroup() {
    const pos = this.tok.next(LexContext.CommandStart).pos;
    const commands = this.list();
    const closeEnd = this.acceptEnd(Token.RBrace, LexContext.Normal);
    if (closeEnd < 0)
      this.error("expected '}' to close brace group", this.tok.getPos());
    const end = closeEnd >= 0 ? closeEnd : pos;
    this._redirects = this.collectTrailingRedirects();
    return { type: "BraceGroup", pos, end, body: this.makeCompoundList(commands) };
  }
  ifClause() {
    const pos = this.tok.next(LexContext.CommandStart).pos;
    const clause = this.makeCompoundList(this.list());
    this.skipSemi();
    if (!this.accept(Token.Then, LexContext.CommandStart))
      this.error("expected 'then'", this.tok.getPos());
    const then_ = this.makeCompoundList(this.list());
    this.skipSemi();
    let else_;
    let end;
    if (this.tok.peek(LexContext.CommandStart).token === Token.Elif) {
      else_ = this.ifClause();
      end = else_.end;
    } else if (this.accept(Token.Else, LexContext.CommandStart)) {
      else_ = this.makeCompoundList(this.list());
      this.skipSemi();
      const closeEnd = this.acceptEnd(Token.Fi, LexContext.CommandStart);
      if (closeEnd < 0)
        this.error("expected 'fi' to close 'if'", this.tok.getPos());
      end = closeEnd >= 0 ? closeEnd : pos;
    } else {
      const closeEnd = this.acceptEnd(Token.Fi, LexContext.CommandStart);
      if (closeEnd < 0)
        this.error("expected 'fi' to close 'if'", this.tok.getPos());
      end = closeEnd >= 0 ? closeEnd : pos;
    }
    this._redirects = this.collectTrailingRedirects();
    return { type: "If", pos, end, clause, then: then_, else: else_ };
  }
  forClause() {
    const pos = this.tok.next(LexContext.CommandStart).pos;
    if (this.tok.peek(LexContext.Normal).token === Token.LParen) {
      return this.cStyleFor(pos);
    }
    const name = this.readWord(LexContext.Normal);
    const wordlist = [];
    this.skipNewlines(LexContext.CommandStart);
    if (this.tok.peek(LexContext.CommandStart).token === Token.In) {
      this.tok.next(LexContext.CommandStart);
      while (this.tok.peek(LexContext.Normal).token === Token.Word) {
        wordlist.push(this.readWord(LexContext.Normal));
      }
    }
    this.skipSemi();
    this.skipNewlines(LexContext.CommandStart);
    if (!this.accept(Token.Do, LexContext.CommandStart))
      this.error("expected 'do'", this.tok.getPos());
    const body = this.list();
    this.skipSemi();
    const closeEnd = this.acceptEnd(Token.Done, LexContext.CommandStart);
    if (closeEnd < 0)
      this.error("expected 'done' to close 'for'", this.tok.getPos());
    const end = closeEnd >= 0 ? closeEnd : pos;
    this._redirects = this.collectTrailingRedirects();
    return { type: "For", pos, end, name, wordlist, body: this.makeCompoundList(body) };
  }
  cStyleFor(pos) {
    const [initStr, testStr, updateStr, initPos, testPos, updatePos] = this.tok.readCStyleForExprs();
    if (this.tok.peek(LexContext.CommandStart).token === Token.Semi)
      this.tok.next(LexContext.CommandStart);
    this.skipNewlines(LexContext.CommandStart);
    if (this.tok.peek(LexContext.CommandStart).token === Token.LBrace) {
      const bg = this.braceGroup();
      return new ArithmeticForImpl(pos, bg.end, bg.body, initStr, testStr, updateStr, initPos, testPos, updatePos);
    }
    if (!this.accept(Token.Do, LexContext.CommandStart))
      this.error("expected 'do'", this.tok.getPos());
    const body = this.list();
    const closeEnd = this.acceptEnd(Token.Done, LexContext.CommandStart);
    if (closeEnd < 0)
      this.error("expected 'done' to close 'for'", this.tok.getPos());
    const end = closeEnd >= 0 ? closeEnd : pos;
    this._redirects = this.collectTrailingRedirects();
    return new ArithmeticForImpl(pos, end, this.makeCompoundList(body), initStr, testStr, updateStr, initPos, testPos, updatePos);
  }
  whileClause() {
    return this.whileOrUntil("while");
  }
  untilClause() {
    return this.whileOrUntil("until");
  }
  whileOrUntil(kind) {
    const pos = this.tok.next(LexContext.CommandStart).pos;
    const clause = this.makeCompoundList(this.list());
    this.skipSemi();
    if (!this.accept(Token.Do, LexContext.CommandStart))
      this.error("expected 'do'", this.tok.getPos());
    const body = this.list();
    this.skipSemi();
    const closeEnd = this.acceptEnd(Token.Done, LexContext.CommandStart);
    if (closeEnd < 0)
      this.error(`expected 'done' to close '${kind}'`, this.tok.getPos());
    const end = closeEnd >= 0 ? closeEnd : pos;
    this._redirects = this.collectTrailingRedirects();
    return { type: "While", pos, end, kind, clause, body: this.makeCompoundList(body) };
  }
  caseClause() {
    const pos = this.tok.next(LexContext.CommandStart).pos;
    const word = this.readWord(LexContext.Normal);
    this.skipNewlines(LexContext.CommandStart);
    if (!this.accept(Token.In, LexContext.CommandStart))
      this.error("expected 'in' after 'case' word", this.tok.getPos());
    this.skipNewlines(LexContext.CommandStart);
    const items = [];
    let t = this.tok.peek(LexContext.CommandStart).token;
    while (t !== Token.Esac && t !== Token.EOF) {
      const itemPos = this.tok.peek(LexContext.Normal).pos;
      this.accept(Token.LParen, LexContext.Normal);
      const pattern = [];
      t = this.tok.peek(LexContext.Normal).token;
      while (t !== Token.RParen && t !== Token.EOF) {
        if (t !== Token.Pipe)
          pattern.push(this.toWord(this.tok.next(LexContext.Normal)));
        else
          this.tok.next(LexContext.Normal);
        t = this.tok.peek(LexContext.Normal).token;
      }
      const rparenEnd = this.acceptEnd(Token.RParen, LexContext.Normal);
      const cmds = this.list();
      let itemEnd = rparenEnd >= 0 ? rparenEnd : itemPos;
      if (cmds.length > 0)
        itemEnd = cmds[cmds.length - 1].end;
      const item = {
        type: "CaseItem",
        pos: itemPos,
        end: itemEnd,
        pattern,
        body: this.makeCompoundList(cmds),
        terminator: undefined
      };
      t = this.tok.peek(LexContext.CommandStart).token;
      if (t === Token.DoubleSemi || t === Token.SemiAmp || t === Token.DoubleSemiAmp) {
        const termTok = this.tok.next(LexContext.CommandStart);
        item.terminator = CASE_TERMINATORS[termTok.token];
        item.end = termTok.end;
      }
      items.push(item);
      this.skipNewlines(LexContext.CommandStart);
      t = this.tok.peek(LexContext.CommandStart).token;
    }
    const closeEnd = this.acceptEnd(Token.Esac, LexContext.CommandStart);
    if (closeEnd < 0)
      this.error("expected 'esac' to close 'case'", this.tok.getPos());
    const end = closeEnd >= 0 ? closeEnd : pos;
    this._redirects = this.collectTrailingRedirects();
    return { type: "Case", pos, end, word, items };
  }
  selectClause() {
    const pos = this.tok.next(LexContext.CommandStart).pos;
    const name = this.readWord(LexContext.Normal);
    const wordlist = [];
    this.skipNewlines(LexContext.CommandStart);
    if (this.tok.peek(LexContext.CommandStart).token === Token.In) {
      this.tok.next(LexContext.CommandStart);
      while (this.tok.peek(LexContext.Normal).token === Token.Word) {
        wordlist.push(this.readWord(LexContext.Normal));
      }
    }
    this.skipSemi();
    this.skipNewlines(LexContext.CommandStart);
    if (!this.accept(Token.Do, LexContext.CommandStart))
      this.error("expected 'do'", this.tok.getPos());
    const body = this.list();
    this.skipSemi();
    const closeEnd = this.acceptEnd(Token.Done, LexContext.CommandStart);
    if (closeEnd < 0)
      this.error("expected 'done' to close 'select'", this.tok.getPos());
    const end = closeEnd >= 0 ? closeEnd : pos;
    this._redirects = this.collectTrailingRedirects();
    return { type: "Select", pos, end, name, wordlist, body: this.makeCompoundList(body) };
  }
  testCommand() {
    const pos = this.tok.next(LexContext.CommandStart).pos;
    const expr = this.parseTestOr();
    const closeEnd = this.acceptEnd(Token.DblRBracket, LexContext.TestMode);
    if (closeEnd < 0 && this.tok.peek(LexContext.Normal).token === Token.EOF)
      this.error("expected ']]' to close '[['", this.tok.getPos());
    const end = closeEnd >= 0 ? closeEnd : pos;
    this._redirects = this.collectTrailingRedirects();
    return { type: "TestCommand", pos, end, expression: expr };
  }
  parseTestOr() {
    let left = this.parseTestAnd();
    while (this.tok.peek(LexContext.TestMode).token === Token.Or) {
      this.tok.next(LexContext.TestMode);
      const right = this.parseTestAnd();
      left = {
        type: "TestLogical",
        pos: left.pos,
        end: right.end,
        operator: "||",
        left,
        right
      };
    }
    return left;
  }
  parseTestAnd() {
    let left = this.parseTestNot();
    while (this.tok.peek(LexContext.TestMode).token === Token.And) {
      this.tok.next(LexContext.TestMode);
      const right = this.parseTestNot();
      left = {
        type: "TestLogical",
        pos: left.pos,
        end: right.end,
        operator: "&&",
        left,
        right
      };
    }
    return left;
  }
  parseTestNot() {
    if (this.tok.peek(LexContext.TestMode).token === Token.Word && this.tok.peek(LexContext.TestMode).value === "!") {
      const notPos = this.tok.next(LexContext.TestMode).pos;
      const operand = this.parseTestNot();
      return { type: "TestNot", pos: notPos, end: operand.end, operand };
    }
    return this.parseTestPrimary();
  }
  parseTestPrimary() {
    if (this.tok.peek(LexContext.TestMode).token === Token.LParen) {
      const openPos = this.tok.next(LexContext.TestMode).pos;
      const expr = this.parseTestOr();
      const closeEnd = this.acceptEnd(Token.RParen, LexContext.TestMode);
      if (closeEnd < 0)
        this.error("expected ')' to close test group", this.tok.getPos());
      const end = closeEnd >= 0 ? closeEnd : openPos;
      return { type: "TestGroup", pos: openPos, end, expression: expr };
    }
    const first = this.tok.next(LexContext.TestMode);
    const val = first.value;
    const firstPos = first.pos;
    const firstEnd = first.end;
    if (UNARY_TEST_OPS[val] === 1) {
      const nt = this.tok.peek(LexContext.TestMode).token;
      if (nt === Token.Word) {
        const operand = this.readWord(LexContext.TestMode);
        return {
          type: "TestUnary",
          pos: firstPos,
          end: operand.end,
          operator: val,
          operand
        };
      }
    }
    const nt = this.tok.peek(LexContext.TestMode);
    if (nt.token === Token.Word && BINARY_TEST_OPS[nt.value] === 1) {
      const op = this.tok.next(LexContext.TestMode).value;
      let right;
      if (op === "=~") {
        right = this.toWord(this.tok.readTestRegexWord());
      } else {
        right = this.readWord(LexContext.TestMode);
      }
      const left = this.toWordFromPosEnd(first, firstPos, firstEnd);
      return {
        type: "TestBinary",
        pos: firstPos,
        end: right.end,
        operator: op,
        left,
        right
      };
    }
    const w = this.toWordFromPosEnd(first, firstPos, firstEnd);
    return { type: "TestUnary", pos: firstPos, end: w.end, operator: "-n", operand: w };
  }
  functionDef() {
    const pos = this.tok.next(LexContext.CommandStart).pos;
    const name = this.readWord(LexContext.Normal);
    if (this.tok.peek(LexContext.CommandStart).token === Token.LParen) {
      this.tok.next(LexContext.CommandStart);
      if (!this.accept(Token.RParen, LexContext.CommandStart))
        this.error("expected ')' after '('", this.tok.getPos());
    }
    this.skipNewlines(LexContext.CommandStart);
    const body = this.commandAsBody();
    const redirects = this._redirects;
    this._redirects = [];
    const end = redirects.length > 0 ? redirects[redirects.length - 1].end : body.end;
    return { type: "Function", pos, end, name, body, redirects };
  }
  simpleCommandOrFunction() {
    const prefix = [];
    let redirects = [];
    let cmdPos = this.tok.peek(LexContext.CommandStart).pos;
    let lastEnd = cmdPos;
    while (this.tok.peek(LexContext.CommandStart).token === Token.Assignment) {
      const t = this.tok.next(LexContext.CommandStart);
      lastEnd = t.end;
      prefix.push(this.parseAssignment(t));
    }
    while (this.tok.peek(LexContext.CommandStart).token === Token.Redirect) {
      redirects = this.collectRedirect(redirects, LexContext.CommandStart);
      lastEnd = redirects[redirects.length - 1].end;
    }
    if (this.tok.peek(LexContext.Normal).token !== Token.Word) {
      if (prefix.length > 0) {
        return {
          type: "Command",
          pos: cmdPos,
          end: lastEnd,
          name: undefined,
          prefix,
          suffix: EMPTY_SUFFIX,
          redirects
        };
      }
      return {
        type: "Command",
        pos: cmdPos,
        end: lastEnd,
        name: undefined,
        prefix: EMPTY_PREFIX,
        suffix: EMPTY_SUFFIX,
        redirects: EMPTY_REDIRECTS
      };
    }
    const name = this.readWord(LexContext.Normal);
    lastEnd = name.end;
    if (this.tok.peek(LexContext.Normal).token === Token.LParen) {
      this.tok.next(LexContext.Normal);
      if (this.tok.peek(LexContext.Normal).token === Token.RParen) {
        this.tok.next(LexContext.Normal);
        this.skipNewlines(LexContext.CommandStart);
        const body = this.commandAsBody();
        const bodyRedirects = this._redirects;
        this._redirects = [];
        const end = bodyRedirects.length > 0 ? bodyRedirects[bodyRedirects.length - 1].end : body.end;
        return { type: "Function", pos: name.pos, end, name, body, redirects: bodyRedirects };
      }
    }
    const suffix = [];
    for (;; ) {
      const st = this.tok.peek(LexContext.Normal).token;
      if (st === Token.Word || st === Token.Assignment) {
        const w = this.readWord(LexContext.Normal);
        suffix.push(w);
        lastEnd = w.end;
      } else if (st === Token.Redirect) {
        redirects = this.collectRedirect(redirects, LexContext.Normal);
        lastEnd = redirects[redirects.length - 1].end;
      } else {
        break;
      }
    }
    return { type: "Command", pos: cmdPos, end: lastEnd, name, prefix, suffix, redirects };
  }
  collectRedirect(redirects, ctx) {
    const t = this.tok.next(ctx);
    const tPos = t.pos;
    const tEnd = t.end;
    const r = {
      pos: tPos,
      end: tEnd,
      operator: REDIRECT_OPS[t.value] ?? ">",
      target: undefined,
      fileDescriptor: t.fileDescriptor,
      variableName: t.variableName,
      content: t.content,
      heredocQuoted: undefined,
      body: undefined
    };
    if (t.content != null) {
      r.target = new WordImpl(t.content, t.targetPos, t.targetEnd, this.source);
    }
    if (t.value === "<<" || t.value === "<<-")
      this.tok.registerHereDocTarget(r);
    redirects.push(r);
    return redirects;
  }
  commandAsBody() {
    const t = this.tok.peek(LexContext.CommandStart).token;
    if (t === Token.LBrace)
      return this.braceGroup();
    if (t === Token.LParen)
      return this.subshell();
    const cmd = this.command();
    const p = this.tok.getPos();
    return cmd ?? { type: "CompoundList", pos: p, end: p, commands: [] };
  }
  readWord(ctx) {
    return this.toWord(this.tok.next(ctx));
  }
  toWord(tok) {
    return new WordImpl(this.source.slice(tok.pos, tok.end), tok.pos, tok.end, this.source);
  }
  toWordFromPosEnd(tok, pos, end) {
    return new WordImpl(this.source.slice(pos, end), pos, end, this.source);
  }
  parseAssignment(tok) {
    const text = this.source.slice(tok.pos, tok.end);
    const tokPos = tok.pos;
    const tokEnd = tok.end;
    const result = {
      type: "Assignment",
      pos: tokPos,
      end: tokEnd,
      text,
      name: undefined,
      value: undefined,
      append: undefined,
      index: undefined,
      array: undefined
    };
    const eqIdx = text.indexOf("=");
    if (eqIdx <= 0)
      return result;
    let nameEnd = eqIdx;
    let append = false;
    let index;
    if (text.charCodeAt(eqIdx - 1) === 43) {
      append = true;
      nameEnd = eqIdx - 1;
    }
    const bracketIdx = text.indexOf("[");
    if (bracketIdx > 0 && bracketIdx < nameEnd) {
      const rbracketIdx = text.indexOf("]", bracketIdx);
      if (rbracketIdx > bracketIdx && rbracketIdx + 1 === nameEnd) {
        index = text.slice(bracketIdx + 1, rbracketIdx);
        nameEnd = bracketIdx;
      }
    }
    const name = text.slice(0, nameEnd);
    result.name = name;
    if (append)
      result.append = true;
    if (index !== undefined)
      result.index = index;
    const valStart = eqIdx + 1;
    const valText = text.slice(valStart);
    if (valText.charCodeAt(0) === 40 && valText.charCodeAt(valText.length - 1) === 41) {
      const inner = valText.slice(1, -1);
      const arrayOffset = tokPos + valStart + 1;
      const elements = this.parseArrayElements(inner, arrayOffset);
      result.array = elements;
    } else {
      result.value = new WordImpl(valText, tokPos + valStart, tokEnd, this.source);
    }
    return result;
  }
  parseArrayElements(inner, offset = 0) {
    const subTok = new Lexer(inner);
    const elements = [];
    while (subTok.peek(LexContext.Normal).token !== Token.EOF) {
      if (subTok.peek(LexContext.Normal).token === Token.Newline) {
        subTok.next(LexContext.Normal);
        continue;
      }
      const t = subTok.next(LexContext.Normal);
      if (t.token === Token.Word || t.token === Token.Assignment) {
        const pos = t.pos + offset;
        const end = t.end + offset;
        elements.push(new WordImpl(this.source.slice(pos, end), pos, end, this.source));
      }
    }
    return elements;
  }
  makeCompoundList(commands) {
    const p = this.tok.getPos();
    const pos = commands.length > 0 ? commands[0].pos : p;
    const end = commands.length > 0 ? commands[commands.length - 1].end : p;
    return { type: "CompoundList", pos, end, commands };
  }
}

// plugins/workflow-agents/hooks/guards/gate-card-core.ts
var CARD_SUMMARY_MAX_CHARS = 1300;
var CARD_LABEL_MAX_CHARS = 130;
var FILE_MAX_BYTES = 256 * 1024;
var HTML_MAX_CHARS = 20000;
function clip(text, max) {
  if (text.length <= max)
    return text;
  let out = "";
  for (const ch of text) {
    if (out.length + ch.length > max - 1)
      break;
    out += ch;
  }
  return out.trimEnd() + "\u2026";
}
function oneLine(text) {
  return text.replace(/\s+/g, " ").trim();
}
function code(text) {
  return "`" + unrendered(text.replace(/`/g, "\u02BC")) + "`";
}
function unrendered(text) {
  return text.replace(/\{\{(?=emoji:)/gi, "{\u200B{");
}
function defuse(text) {
  return text.replace(/<(?=[!@#a-z])/gi, "\u2039");
}
function inline(text) {
  return defuse(oneLine(text));
}
function quoteBlock(text) {
  return unrendered(defuse(text)).split(`
`).map((line) => `> ${line}`).join(`
`);
}
var BREAKS_CODE_BLOCK = /(?=~)(?<=^\s*)~{3,}|`{3,}|\{\{emoji:/im;
function messageBlock(text) {
  return BREAKS_CODE_BLOCK.test(text) ? quoteBlock(text) : ["```", defuse(text), "```"].join(`
`);
}
var WALK_MAX_DEPTH = 200;
function walk(node, visit, nested = false, seen = new WeakSet, depth = 0) {
  if (!node || typeof node !== "object" || seen.has(node))
    return;
  if (depth > WALK_MAX_DEPTH)
    throw new RangeError("command nests too deeply to describe");
  spend(1);
  seen.add(node);
  if (Array.isArray(node)) {
    for (const child of node)
      walk(child, visit, nested, seen, depth + 1);
    return;
  }
  const record = node;
  visit(record, nested);
  const inner = nested || record.type === "CommandExpansion" || record.type === "ProcessSubstitution";
  for (const child of Object.values(record))
    walk(child, visit, inner, seen, depth + 1);
  if ("text" in record && !Object.prototype.hasOwnProperty.call(record, "parts"))
    walk(record.parts, visit, inner, seen, depth + 1);
}

class ShellParseError extends Error {
  script;
  at;
}
var EXPANSION_QUOTE = "a quote inside a parameter expansion";
var DOLLAR_QUOTE = "a $' inside double quotes";
var UNREAD_WORD = "a word the parser can end somewhere other than bash does";
var SHELL_METACHARS = ` \t
;&|<>()`;
var HEREDOC_REWRITES_MAX = 32;
function bashHeredocDelimiter(src, i) {
  if (src[i] === "#")
    return null;
  let delimiter = "";
  let quoted = false;
  let j = i;
  while (j < src.length && !SHELL_METACHARS.includes(src[j])) {
    const c = src[j];
    if (c === "'") {
      const close = src.indexOf("'", j + 1);
      if (close < 0)
        return null;
      delimiter += src.slice(j + 1, close);
      quoted = true;
      j = close + 1;
    } else if (c === '"') {
      let k = j + 1;
      for (;k < src.length && src[k] !== '"'; k++) {
        if (src[k] === "$" || src[k] === "`")
          return null;
        if (src[k] === "\\") {
          const next = src[k + 1];
          if (next === undefined || next === `
`)
            return null;
          if ('"\\$`'.includes(next)) {
            delimiter += next;
            k++;
            continue;
          }
        }
        delimiter += src[k];
      }
      if (k >= src.length)
        return null;
      quoted = true;
      j = k + 1;
    } else if (c === "\\") {
      const next = src[j + 1];
      if (next === undefined || next === `
`)
        return null;
      delimiter += next;
      quoted = true;
      j += 2;
    } else if (c === "`" || c === "$" && /^[('"{[]/.test(src[j + 1] ?? "")) {
      return null;
    } else {
      delimiter += c;
      j++;
    }
  }
  return j === i || delimiter.includes(`
`) ? null : { delimiter, quoted, end: j };
}
function heredocWordStart(src, r) {
  const op = src.indexOf("<<", r.pos);
  if (op < 0 || op >= r.end)
    return null;
  let i = op + (r.operator === "<<-" ? 3 : 2);
  while (src[i] === " " || src[i] === "\t")
    i++;
  return i;
}
function heredocRedirects(node, out = [], seen = new WeakSet, depth = 0) {
  if (!node || typeof node !== "object" || seen.has(node))
    return out;
  if (depth > WALK_MAX_DEPTH)
    throw new ShellParseError("command nests too deeply to read");
  seen.add(node);
  const record = node;
  if (depth > 0 && (record.type === "CommandExpansion" || record.type === "ProcessSubstitution"))
    return out;
  if ((record.operator === "<<" || record.operator === "<<-") && typeof record.pos === "number")
    out.push(record);
  for (const child of Object.values(record))
    heredocRedirects(child, out, seen, depth + 1);
  return out;
}
var HEREDOC_OPERATOR = /(?<!<)<<(?!<)/;
function dropsRedirects(node, src, seen = new WeakSet, depth = 0) {
  if (!node || typeof node !== "object" || seen.has(node))
    return false;
  if (depth > WALK_MAX_DEPTH)
    throw new ShellParseError("command nests too deeply to read");
  seen.add(node);
  const r = node;
  if (depth > 0 && (r.type === "CommandExpansion" || r.type === "ProcessSubstitution"))
    return false;
  const nameless = r.type === "Command" && !r.name && !r.prefix?.length && !r.suffix?.length && !r.redirects?.length;
  if ((r.type === "Coproc" || nameless) && typeof r.pos === "number" && typeof r.end === "number" && HEREDOC_OPERATOR.test(src.slice(r.pos, r.end)))
    return true;
  return Object.values(r).some((child) => dropsRedirects(child, src, seen, depth + 1));
}
function misreadHeredoc(script, src) {
  for (const r of heredocRedirects(script).sort((a, b) => a.pos - b.pos)) {
    const start = heredocWordStart(src, r);
    if (start === null)
      throw new ShellParseError("a heredoc operator the guard cannot locate");
    const bash = bashHeredocDelimiter(src, start);
    if (!bash || bash.delimiter !== String(r.target?.text ?? "") || bash.quoted !== Boolean(r.heredocQuoted) || bash.end !== r.end) {
      return { start, bash };
    }
    if (!bash.quoted && continuationMisread(String(r.content ?? ""), bash.delimiter, r.operator === "<<-"))
      return { start, bash: null };
  }
  return null;
}
function continuationMisread(body, delimiter, stripTabs) {
  const lines = body.split(`
`);
  if (lines.at(-1) === "")
    lines.pop();
  for (let i = 0;i < lines.length; i++) {
    let line = lines[i];
    let joined = false;
    while (endsInContinuation(line)) {
      if (i + 1 >= lines.length)
        return true;
      line = line.slice(0, -1) + lines[++i];
      joined = true;
    }
    if (joined && (line === delimiter || stripTabs && line.replace(/^\t+/, "") === delimiter))
      return true;
  }
  return false;
}
function endsInContinuation(line) {
  let n = 0;
  while (n < line.length && line[line.length - 1 - n] === "\\")
    n++;
  return n % 2 === 1;
}
function canonicalDelimiter(delimiter, quoted, length) {
  const forms = quoted ? [`'${delimiter}'`, ...delimiter && ![...SHELL_METACHARS, "'", '"'].some((c) => delimiter.includes(c)) ? [`\\${delimiter.replace(/\\/g, "\\\\")}`] : []] : [];
  const form = forms.filter((f) => f.length <= length && !(f.startsWith("'") && delimiter.includes("'"))).sort((a, b) => a.length - b.length)[0];
  return form === undefined ? null : " ".repeat(length - form.length) + form;
}
function parseShell(command) {
  if (/\$\{[\s|]/.test(command))
    throw new ShellParseError("a ${ } holding a command");
  unreadSubstitution = false;
  parseBudget = PARSE_BUDGET;
  const read = {};
  let src = command;
  try {
    for (let round = 0;; round++) {
      try {
        const script = readShell(src, read);
        if (unreadSubstitution)
          throw new ShellParseError("a $( ) the guard cannot read the way bash does");
        return script;
      } catch (e) {
        if (!(e instanceof ShellParseError))
          throw e;
        e.script = read.script;
        if (e.message !== DOLLAR_QUOTE || e.at === undefined || round >= DOLLAR_REWRITES_MAX)
          throw e;
        src = `${src.slice(0, e.at)}\xA4${src.slice(e.at + 1)}`;
      }
    }
  } finally {
    parseBudget = Infinity;
  }
}
var DOLLAR_REWRITES_MAX = 32;
var PARSE_BUDGET = 20000000;
var parseBudget = Infinity;
function spend(n) {
  parseBudget -= n;
  if (parseBudget < 0)
    throw new ShellParseError("a line too complex to read");
}
function readShell(command, read) {
  if (!command.includes("<<"))
    return wholeParse(read.script = parse(command), command);
  let src = command;
  for (let round = 0;round <= HEREDOC_REWRITES_MAX; round++) {
    const ast = read.script = parse(src);
    const misread = misreadHeredoc(ast, src);
    if (!misread) {
      if (dropsRedirects(ast, src))
        throw new ShellParseError("a heredoc on a command the parser drops redirects from");
      checkNestedHeredocs(ast);
      return wholeParse(ast, src);
    }
    const { start, bash } = misread;
    if (!bash)
      throw new ShellParseError("a heredoc delimiter the guard cannot read the way bash does");
    const form = canonicalDelimiter(bash.delimiter, bash.quoted, bash.end - start);
    if (form === null)
      throw new ShellParseError("a heredoc delimiter the guard cannot read the way bash does");
    src = src.slice(0, start) + form + src.slice(bash.end);
  }
  throw new ShellParseError("too many heredocs to read");
}
function wholeParse(script, src) {
  if (/[$<>](?:\\\n)+/.test(src))
    throw new ShellParseError("a line continuation right after $, < or >");
  for (let at = src.indexOf("$((");at >= 0; at = src.indexOf("$((", at + 1)) {
    if (!readsAsArithmetic(src.slice(at), 2))
      throw new ShellParseError("arithmetic bash reads as a command substitution");
  }
  covers(script, src);
  const bodies = new Set(heredocRedirects(script).map((r) => r.body).filter(Boolean));
  const targets = new Set;
  const patterns = new Set;
  let error = null;
  try {
    walk(script, (n, nested) => {
      if (Array.isArray(n.errors) && n.errors.length)
        error ??= String(n.errors[0].message);
      if (bodies.has(n))
        return;
      const text = typeof n.text === "string" ? n.text : "";
      if (n.operator && n.target)
        targets.add(n.target);
      if (n.operator && n.right)
        patterns.add(n.right);
      if (n.operator && n.body)
        bodies.add(n.body);
      if (n.type === undefined ? "text" in n && n.end > n.pos : n.type === "Assignment" && /^\w+\[/.test(text)) {
        const raw = !nested ? src.slice(n.pos, n.end) : targets.has(n) ? n.parts?.map((p) => p.text).join("") ?? text : text;
        const substitutions = (n.parts ?? []).filter((p) => p.type === "ProcessSubstitution").length;
        const misread = misreadWord(raw, n.type === undefined && !patterns.has(n), substitutions);
        if (misread) {
          throw Object.assign(new ShellParseError(misread.why), nested || misread.at === undefined ? {} : { at: n.pos + misread.at });
        }
      }
      if (n.type === "ArithmeticExpansion" && text.startsWith("$((") && !(readsAsArithmetic(text, 2) && text.endsWith("))") && closesAt(text, 2) === text.length - 2)) {
        throw new ShellParseError("arithmetic the parser ends early");
      }
      if (text.includes(`
`) && misreadAcrossLines(text, !text.includes("<<"))) {
        throw new ShellParseError("a multi-line word the parser reads differently from bash");
      }
      const open = (n.type === "Assignment" ? text.match(/^[A-Za-z_]\w*\[/) : n.type === "ParameterExpansion" ? text.match(/^\$\{[#!]?[A-Za-z_]\w*\[/) : null)?.[0].length;
      if (open !== undefined && /\$\(|`|[<>]\(/.test(subscriptAt(text, open)))
        throw new ShellParseError("a substitution inside an array subscript");
      if (n.type !== "CommandExpansion" && n.type !== "ProcessSubstitution")
        return;
      covers(n.script, text.startsWith("`") ? text.slice(1, -1).replace(/\\([$`\\])/g, "$1") : text.slice(2, -1));
    });
  } catch (e) {
    throw e instanceof RangeError ? new ShellParseError(e.message) : e;
  }
  if (error)
    throw new ShellParseError(error);
  return script;
}
function misreadAcrossLines(text, checkQuoted) {
  let quote = null;
  let quoted = false;
  let real = false;
  for (let k = 0;k < text.length; k++) {
    const c = text[k];
    const opens = c === "`" || c === "$" && text[k + 1] === "(";
    if (quote === "'") {
      if (c === "'")
        quote = null;
      else if (opens)
        quoted = true;
    } else if (c === "\\") {
      k++;
    } else if (opens) {
      real = true;
    } else if (quote === '"') {
      if (c === '"')
        quote = null;
    } else if (c === "'" || c === '"') {
      quote = c;
    } else if ((c === "<" || c === ">") && text[k + 1] === "(") {
      return true;
    }
  }
  return checkQuoted && quoted && real;
}
function misreadWord(text, word, substitutions) {
  const open = [];
  for (let k = 0;k < text.length; k++) {
    const c = text[k];
    const next = text[k + 1];
    const top = open.at(-1);
    if (c === "\\" || c === "$" && next === "$") {
      k++;
    } else if (c === top?.closer) {
      open.pop();
    } else if (c === '"') {
      open.push({ closer: '"', quoted: true });
    } else if (c === "$" && next === "{") {
      open.push({ closer: "}", quoted: top?.quoted ?? false });
      k++;
    } else if (c === "$" && next === "(") {
      k = next === text[k + 2] && readsAsArithmetic(text.slice(k + 1), 1) ? k + 1 + closesAt(text.slice(k + 1), 1) + 1 : substitutionClose(text, k + 2);
      if (k < 0 || k >= text.length)
        return { why: UNREAD_WORD };
    } else if (!top && next === "(" && "<>=?*+@!".includes(c)) {
      if ((c === "<" || c === ">") && --substitutions < 0)
        return { why: UNREAD_WORD };
      k = substitutionClose(text, k + 2);
      if (k < 0 || k >= text.length)
        return { why: UNREAD_WORD };
    } else if (c === "$" && next === "[") {
      k = bracketEnd(text, k + 1, [], 0);
      if (k < 0)
        return { why: UNREAD_WORD };
    } else if (word && !top && SHELL_METACHARS.includes(c)) {
      return { why: UNREAD_WORD };
    } else if (c === "`") {
      k = backtickEnd(text, k);
      if (k < 0)
        return { why: UNREAD_WORD };
    } else if (c === "'" || c === "$" && next === "'") {
      if (open.some((o) => o.closer === "}" && (o.quoted || c === "$")))
        return { why: EXPANSION_QUOTE };
      if (top?.quoted && c === "$")
        return { why: DOLLAR_QUOTE, at: k };
      if (top?.quoted)
        continue;
      k = c === "$" ? ansiCQuoteEnd(text, k + 1) : text.indexOf("'", k + 1);
      if (k < 0)
        return { why: UNREAD_WORD };
    }
  }
  return open.length ? { why: UNREAD_WORD } : null;
}
function subscriptAt(text, start) {
  let depth = 1;
  for (let k = start;k < text.length; k++) {
    const c = text[k];
    if (c === "\\")
      k++;
    else if (c === "'" || c === '"') {
      const close = text.indexOf(c, k + 1);
      if (close < 0)
        return text.slice(start);
      k = close;
    } else if (c === "[")
      depth++;
    else if (c === "]" && --depth === 0)
      return text.slice(start, k);
  }
  return text.slice(start);
}
function closesAt(text, open) {
  let depth = 0;
  for (let k = open;k < text.length; k++) {
    spend(1);
    const c = text[k];
    if (c === "'" || c === '"') {
      const close = text.indexOf(c, k + 1);
      if (close < 0)
        return -1;
      k = close;
    } else if (c === "(") {
      depth++;
    } else if (c === ")" && --depth === 0) {
      return k;
    }
  }
  return -1;
}
function readsAsArithmetic(text, open) {
  let depth = 0;
  for (let k = open;k < text.length; k++) {
    spend(1);
    const c = text[k];
    if (c === "\\" && text[k + 1] === `
`) {
      k++;
      continue;
    }
    if (c === "\\" || c === "`")
      return false;
    if (c === "'" || c === '"') {
      const close = text.indexOf(c, k + 1);
      if (close < 0 || /[()]/.test(text.slice(k + 1, close)))
        return false;
      k = close;
    } else if (c === "(") {
      depth++;
    } else if (c === ")" && --depth === 0) {
      return text[k + 1] === ")";
    }
  }
  return false;
}
function covers(script, src) {
  const spans = [];
  const seen = new WeakSet;
  const collect = (node, depth) => {
    if (!node || typeof node !== "object" || seen.has(node))
      return;
    if (depth > WALK_MAX_DEPTH)
      throw new ShellParseError("command nests too deeply to read");
    seen.add(node);
    const r = node;
    if (depth > 0 && typeof r.pos === "number" && typeof r.end === "number" && r.end > r.pos)
      spans.push([r.pos, r.end]);
    if (r.type === "ArithmeticCommand" && !readsAsArithmetic(src.slice(r.pos, r.end), 1)) {
      throw new ShellParseError("arithmetic bash reads as a subshell");
    }
    for (const [key, child] of Object.entries(r))
      if (key !== "parts" && key !== "script" && key !== "parent")
        collect(child, depth + 1);
  };
  collect(script, 0);
  spans.sort((a, b) => a[0] - b[0]);
  const merged = [];
  for (const [pos, end] of spans) {
    const last = merged.at(-1);
    if (last && pos <= last[1])
      last[1] = Math.max(last[1], end);
    else
      merged.push([pos, end]);
  }
  const heredocs = heredocRedirects(script).sort((a, b) => a.pos - b.pos);
  const pending = [];
  let i = 0;
  const between = (end) => {
    while (i < end) {
      const c = src[i];
      if (c === " " || c === "\t" || c === ";") {
        i++;
      } else if (c === "\\" && src[i + 1] === `
`) {
        i += 2;
      } else if (c === "#" && startsComment(src, i)) {
        const eol = src.indexOf(`
`, i);
        i = eol < 0 ? src.length : eol;
      } else if (c === `
`) {
        i++;
        for (const h of pending.splice(0)) {
          if (!src.startsWith(h.body, i))
            return false;
          i += h.body.length;
          if (i === src.length)
            continue;
          if (h.tabs)
            while (src[i] === "\t")
              i++;
          if (!src.startsWith(h.delimiter, i))
            return false;
          i += h.delimiter.length;
          if (i < src.length && src[i++] !== `
`)
            return false;
        }
      } else {
        return false;
      }
    }
    return true;
  };
  for (const [pos, end] of merged) {
    if (end <= i)
      continue;
    if (pos < i || !between(pos))
      throw new ShellParseError("text the parser skipped");
    if (i > pos) {
      if (end > i)
        throw new ShellParseError("text the parser skipped");
      continue;
    }
    i = end;
    for (const r of heredocs) {
      if (r.pos < pos || r.pos >= end)
        continue;
      let eol = src.indexOf(`
`, r.end);
      while (eol > 0 && src[eol - 1] === "\\")
        eol = src.indexOf(`
`, eol + 1);
      if (eol >= 0 && eol < end)
        continue;
      const start = heredocWordStart(src, r);
      const word = start === null ? null : bashHeredocDelimiter(src, start);
      if (!word)
        throw new ShellParseError("a heredoc operator the guard cannot locate");
      pending.push({ body: String(r.content ?? ""), delimiter: word.delimiter, tabs: r.operator === "<<-" });
    }
  }
  if (!between(src.length) || pending.length)
    throw new ShellParseError("text the parser skipped");
}
function startsComment(src, i) {
  let p = i;
  while (p >= 2 && src[p - 1] === `
` && src[p - 2] === "\\")
    p -= 2;
  return p === 0 || ` \t
;&|`.includes(src[p - 1]);
}
var unreadSubstitution = false;
async function readSubstitutionsPastHeredocBodies() {
  const scan = Lexer?.prototype?.extractBalanced;
  const ansi = Lexer?.prototype?.readAnsiCQuoted;
  if (typeof scan !== "function" || typeof ansi !== "function")
    return;
  Lexer.prototype.readAnsiCQuoted = function() {
    if (!this.src.endsWith("\\") || ansiCQuoteEnd(this.src, this.pos - 1) >= 0)
      return ansi.call(this);
    unreadSubstitution = true;
    const text = this.src.slice(this.pos);
    this.pos = this.src.length;
    return text;
  };
  Lexer.prototype.extractBalanced = function() {
    const src = this.src;
    const start = this.pos;
    if (src.indexOf("<<", start) < 0 && src.indexOf("#", start) < 0)
      return scan.call(this);
    const blanks = [];
    const end = substitutionEnd(src, start, blanks, 0);
    if (end < 0)
      unreadSubstitution = true;
    if (end < 0 || end >= src.length || !blanks.length)
      return scan.call(this);
    this.src = blanked(src, blanks);
    let inner;
    try {
      inner = scan.call(this);
    } finally {
      this.src = src;
    }
    if (start + inner.length === end)
      return src.slice(start, end);
    this.pos = start;
    return scan.call(this);
  };
}
function blanked(src, spans) {
  let out = "";
  let at = 0;
  for (const [from, to] of [...spans].sort((x, y) => x[0] - y[0])) {
    out += src.slice(at, from) + src.slice(from, to).replace(/[^\n]/g, " ");
    at = to;
  }
  return out + src.slice(at);
}
function substitutionClose(src, start) {
  return substitutionEnd(src, start, [], 0);
}
function substitutionEnd(src, start, blanks, depth) {
  if (depth > WALK_MAX_DEPTH)
    return -1;
  let pending = [];
  let parens = 1;
  const cases = [];
  for (let i = start;i < src.length; i++) {
    spend(1);
    const c = src[i];
    if (c === "\\") {
      i++;
    } else if (c === "$" && src[i + 1] === "'") {
      i = ansiCQuoteEnd(src, i + 1);
      if (i < 0)
        return -1;
    } else if (c === "$" && (src[i + 1] === "{" || src[i + 1] === "[")) {
      i = bracketEnd(src, i + 1, blanks, depth);
      if (i < 0)
        return -1;
    } else if (c === "'") {
      i = src.indexOf("'", i + 1);
      if (i < 0)
        return -1;
    } else if (c === "`") {
      i = backtickEnd(src, i);
      if (i < 0)
        return -1;
    } else if (c === '"') {
      i = doubleQuoteEnd(src, i, blanks, depth);
      if (i < 0)
        return -1;
    } else if (c === "#" && (startsComment(src, i) || src[i - 1] === "(")) {
      const eol = src.indexOf(`
`, i);
      blanks.push([i, eol < 0 ? src.length : eol]);
      i = (eol < 0 ? src.length : eol) - 1;
    } else if (c === "(" && src[i + 1] === "(" && readsAsArithmetic(src.slice(i), 1)) {
      i += closesAt(src.slice(i), 1) + 1;
    } else if (c === "(") {
      parens++;
    } else if (c === ")") {
      if (cases.at(-1) !== parens && --parens === 0)
        return i;
    } else if (/^case(?=[\s;&|()]|$)/.test(src.slice(i, i + 5)) && commandStart(src, i, start)) {
      cases.push(parens);
      i += 3;
    } else if (cases.length && /^esac(?=[\s;&|()]|$)/.test(src.slice(i, i + 5)) && commandStart(src, i, start)) {
      cases.pop();
      i += 3;
    } else if (c === "<" && src[i + 1] === "<" && src[i + 2] !== "<" && src[i - 1] !== "<") {
      const tabs = src[i + 2] === "-";
      let w = i + (tabs ? 3 : 2);
      while (src[w] === " " || src[w] === "\t")
        w++;
      const word = bashHeredocDelimiter(src, w);
      if (!word)
        return -1;
      pending.push({ delimiter: word.delimiter, tabs });
      i = word.end - 1;
    } else if (c === `
` && pending.length) {
      let p = i + 1;
      for (const h of pending) {
        const bodyStart = p;
        for (;; ) {
          const eol = src.indexOf(`
`, p);
          const raw = src.slice(p, eol < 0 ? src.length : eol);
          const line = h.tabs ? raw.replace(/^\t+/, "") : raw;
          if (line === h.delimiter) {
            blanks.push([bodyStart, p]);
            p = eol < 0 ? src.length : eol + 1;
            break;
          }
          if (line.startsWith(h.delimiter) && line.includes(")"))
            return -1;
          if (eol < 0) {
            blanks.push([bodyStart, src.length]);
            p = src.length;
            break;
          }
          p = eol + 1;
        }
      }
      pending = [];
      i = p - 1;
    }
  }
  return src.length;
}
function commandStart(src, i, start) {
  let p = i;
  while (p > start && (src[p - 1] === " " || src[p - 1] === "\t"))
    p--;
  if (src[p - 1] === "(" && src[p - 2] === "=")
    return false;
  if (p === start || `;&|(
`.includes(src[p - 1]))
    return true;
  return /(?:^|[\s;&|(])(?:do|then|else|elif|\{|!)$/.test(src.slice(Math.max(start, p - 6), p));
}
function doubleQuoteEnd(src, open, blanks, depth) {
  for (let k = open + 1;k < src.length; k++) {
    const c = src[k];
    if (c === "\\") {
      k++;
    } else if (c === '"') {
      return k;
    } else if (c === "`") {
      k = backtickEnd(src, k);
      if (k < 0)
        return -1;
    } else if (c === "$" && src[k + 1] === "(") {
      k = src[k + 2] === "(" && readsAsArithmetic(src.slice(k + 1), 1) ? k + 1 + closesAt(src.slice(k + 1), 1) + 1 : substitutionEnd(src, k + 2, blanks, depth + 1);
      if (k < 0 || k >= src.length)
        return -1;
    }
  }
  return -1;
}
function bracketEnd(src, open, blanks, depth) {
  const [opener, closer] = src[open] === "{" ? ["{", "}"] : ["[", "]"];
  let level = 1;
  for (let k = open + 1;k < src.length; k++) {
    const c = src[k];
    if (c === "\\") {
      k++;
    } else if (c === "'") {
      k = src.indexOf("'", k + 1);
      if (k < 0)
        return -1;
    } else if (c === '"') {
      k = doubleQuoteEnd(src, k, blanks, depth);
      if (k < 0)
        return -1;
    } else if (c === "`") {
      k = backtickEnd(src, k);
      if (k < 0)
        return -1;
    } else if (c === "$" && src[k + 1] === "(") {
      k = substitutionEnd(src, k + 2, blanks, depth + 1);
      if (k < 0 || k >= src.length)
        return -1;
    } else if (c === "$" && src[k + 1] === opener) {
      level++;
      k++;
    } else if (c === "$" && (src[k + 1] === "'" || src[k + 1] === (opener === "{" ? "[" : "{"))) {
      return -1;
    } else if (c === opener && opener === "[") {
      level++;
    } else if (c === closer && --level === 0) {
      return k;
    }
  }
  return -1;
}
function backtickEnd(src, open) {
  for (let k = open + 1;k < src.length; k++) {
    if (src[k] === "\\")
      k++;
    else if (src[k] === "`")
      return k;
  }
  return -1;
}
function ansiCQuoteEnd(src, open) {
  for (let k = open + 1;k < src.length; k++) {
    if (src[k] === "\\")
      k++;
    else if (src[k] === "'")
      return k;
  }
  return -1;
}
function checkNestedHeredocs(ast) {
  try {
    walk(ast, visitSubstitution);
  } catch (e) {
    throw e instanceof RangeError ? new ShellParseError(e.message) : e;
  }
}
function visitSubstitution(n) {
  if (n.type !== "CommandExpansion" && n.type !== "ProcessSubstitution")
    return;
  const text = String(n.text ?? "");
  const backtick = text.startsWith("`");
  const inner = backtick ? text.slice(1, -1) : text.slice(2, -1);
  if (HEREDOC_OPERATOR.test(inner) && dropsRedirects(n.script, inner)) {
    throw new ShellParseError("a heredoc on a command the parser drops redirects from");
  }
  if (!heredocRedirects(n.script).length)
    return;
  if (backtick && inner.includes("\\") || misreadHeredoc(n.script, inner)) {
    throw new ShellParseError("a heredoc inside a command substitution whose delimiter the guard cannot read the way bash does");
  }
}
function catFileOf(script) {
  const commands = [];
  walk(script, (n) => {
    if (n.type === "Command")
      commands.push(n);
  });
  if (commands.length !== 1)
    return null;
  const [cmd] = commands;
  const args = (cmd.suffix || []).map((s) => String(s.text ?? s.value ?? ""));
  if (cmd.name?.text !== "cat" || args.length !== 1 || (cmd.prefix || []).length)
    return null;
  return /^\/[^\s'"$`\\]*$/.test(args[0]) ? args[0] : null;
}
var ANSI_C_ESCAPES = { n: `
`, t: "\t", r: "\r", "'": "'", '"': '"', "\\": "\\", a: "\x07", e: "\x1B" };
function closeParen(text, open) {
  let depth = 0;
  for (let i = open;i < text.length; i++) {
    if (text[i] === "(")
      depth++;
    else if (text[i] === ")" && --depth === 0)
      return i + 1;
  }
  return text.length;
}
function evalWord(text, view, pos, keepQuotes = false, joinSplit = false, placeholder) {
  const unresolved = [];
  const note = (s) => {
    const c = clip(s, 40);
    if (!unresolved.includes(c))
      unresolved.push(c);
  };
  let out = "";
  let i = 0;
  let quote = "";
  const dollar = () => {
    const rest = text.slice(i);
    const simple = rest.match(/^\$(?:\{([A-Za-z_]\w*)\}|([A-Za-z_]\w*))/);
    if (simple) {
      const value = view.valueAt(simple[1] ?? simple[2], pos);
      if (value?.kind === "text" && (quote === '"' || joinSplit || !/\s/.test(value.value)) && out.length + value.value.length <= RESOLVE_MAX_CHARS) {
        out += value.value;
      } else {
        out += placeholder ?? simple[0];
        note(simple[0]);
      }
      i += simple[0].length;
      return;
    }
    let end;
    if (rest.startsWith("$(")) {
      end = closeParen(text, i + 1);
      if (placeholder !== undefined) {
        const close = rest.startsWith("$((") && readsAsArithmetic(rest, 2) ? i + closesAt(rest, 2) + 1 : substitutionClose(text, i + 2);
        if (close < 0 || close >= text.length) {
          note(text.slice(i, end));
          out = placeholder;
          i = text.length;
          return;
        }
        end = close + 1;
      }
    } else if (rest.startsWith("${")) {
      const c = text.indexOf("}", i);
      end = c < 0 ? text.length : c + 1;
      if (placeholder !== undefined) {
        const close = bracketEnd(text, i + 1, [], 0);
        if (close < 0 || close !== c && quote === '"' && text.slice(i, close).includes("'")) {
          note(text.slice(i, end));
          out = placeholder;
          i = text.length;
          return;
        }
        end = close + 1;
      }
    } else if (/^\$[0-9#?$!*@-]/.test(rest))
      end = i + 2;
    else {
      out += "$";
      i++;
      return;
    }
    out += placeholder ?? text.slice(i, end);
    note(text.slice(i, end));
    i = end;
  };
  while (i < text.length) {
    const c = text[i];
    if (quote === '"') {
      if (c === '"') {
        quote = "";
        if (keepQuotes)
          out += c;
        i++;
      } else if (c === "\\" && text[i + 1] === `
`)
        i += 2;
      else if (c === "\\" && i + 1 < text.length && '"\\$`'.includes(text[i + 1])) {
        if (keepQuotes)
          out += c;
        out += text[i + 1];
        i += 2;
      } else if (c === "$")
        dollar();
      else if (c === "`") {
        const e = text.indexOf("`", i + 1);
        const end = e < 0 ? text.length : e + 1;
        out += placeholder ?? text.slice(i, end);
        note(text.slice(i, end));
        i = end;
      } else {
        out += c;
        i++;
      }
    } else if (c === "$" && text[i + 1] === "'") {
      let j = i + 2;
      let literal = "";
      while (j < text.length && text[j] !== "'") {
        if (text[j] === "\\" && j + 1 < text.length) {
          const esc = text[j + 1];
          const hex = esc === "x" ? text.slice(j + 2).match(/^[0-9a-fA-F]{1,2}/)?.[0] : undefined;
          if (hex) {
            literal += String.fromCharCode(parseInt(hex, 16));
            j += 2 + hex.length;
            continue;
          }
          literal += ANSI_C_ESCAPES[esc] ?? `\\${esc}`;
          j += 2;
        } else
          literal += text[j++];
      }
      out += keepQuotes ? text.slice(i, Math.min(text.length, j + 1)) : literal;
      i = j + 1;
    } else if (c === "'") {
      const e = text.indexOf("'", i + 1);
      const end = e < 0 ? text.length : e;
      out += keepQuotes ? text.slice(i, Math.min(text.length, end + 1)) : text.slice(i + 1, end);
      i = end + 1;
    } else if (c === '"' || c === "$" && text[i + 1] === '"') {
      if (c === "$")
        i++;
      quote = '"';
      if (keepQuotes)
        out += '"';
      i++;
    } else if (c === "\\" && text[i + 1] === `
`) {
      i += 2;
    } else if (c === "\\" && i + 1 < text.length) {
      if (keepQuotes)
        out += c;
      out += text[i + 1];
      i += 2;
    } else if (c === "$")
      dollar();
    else if (c === "`") {
      const e = text.indexOf("`", i + 1);
      const end = e < 0 ? text.length : e + 1;
      out += placeholder ?? text.slice(i, end);
      note(text.slice(i, end));
      i = end;
    } else {
      out += c;
      i++;
    }
  }
  return { value: out, unresolved };
}
var BASH_BUILTINS = new Set([
  "alias",
  "bg",
  "bind",
  "break",
  "builtin",
  "caller",
  "cd",
  "command",
  "compgen",
  "complete",
  "compopt",
  "continue",
  "declare",
  "dirs",
  "disown",
  "echo",
  "enable",
  "eval",
  "exec",
  "exit",
  "export",
  "false",
  "fc",
  "fg",
  "getopts",
  "hash",
  "help",
  "history",
  "jobs",
  "kill",
  "let",
  "local",
  "logout",
  "mapfile",
  "popd",
  "printf",
  "pushd",
  "pwd",
  "read",
  "readarray",
  "readonly",
  "return",
  "set",
  "shift",
  "shopt",
  "source",
  "suspend",
  "test",
  "times",
  "trap",
  "true",
  "type",
  "typeset",
  "ulimit",
  "umask",
  "unalias",
  "unset",
  "wait",
  ".",
  ":",
  "["
]);
var NON_ASSIGNING_BUILTINS = new Set([
  "cd",
  "echo",
  "exit",
  "false",
  "help",
  "jobs",
  "kill",
  "pwd",
  "return",
  "shift",
  "times",
  "true",
  "type",
  "ulimit",
  "umask",
  ":"
]);
var ASSIGNING_NODES = new Set(["Function", "ArithmeticCommand", "ArithmeticFor", "ArithmeticExpansion", "Coproc", "TestCommand"]);
var SHELL_MANAGED = /^(?:RANDOM|SRANDOM|SECONDS|LINENO|EPOCHSECONDS|EPOCHREALTIME|BASHPID|UID|EUID|PPID|PWD|OLDPWD|HISTCMD|_|IFS|BASH_\w*|BASH)$/;
var RESOLVE_MAX_CHARS = 64 * 1024;
var NO_VARIABLES = { commands: [], valueAt: () => {
  return;
}, commandAt: () => {
  return;
} };
function shellUnquote(text) {
  return evalWord(text, NO_VARIABLES, 0).value;
}
var NOTE_FILE = /^(?!(?:.*\/)?\.[^./])[\w@%+=:,./-]+\.(?:md|txt|log)$/;
var NOTE_LINE_COMMANDS = new Set(["cat", "cd", "echo", "true", ":", "mkdir", "date", "ls", "head", "tail", "wc"]);
function storedHeredoc(node, command) {
  const heredoc = node.redirects.find((r) => r.operator === "<<" || r.operator === "<<-");
  if (!heredoc?.heredocQuoted)
    return null;
  const writes = node.redirects.filter((r) => r !== heredoc);
  if (!writes.every((r) => r.operator === ">" || r.operator === ">>"))
    return null;
  const files = writes.map((r) => command.slice(r.target.pos, r.target.end)).filter((f) => f !== "/dev/null");
  return files.length && files.every((f) => NOTE_FILE.test(f)) ? heredoc : null;
}
function withoutStoredHeredocs(command) {
  if (!HEREDOC_OPERATOR.test(command))
    return command;
  let script;
  try {
    script = parseShell(command);
  } catch {
    return command;
  }
  const steps = (script?.commands ?? []).flatMap((s) => s.command?.type === "AndOr" ? s.command.commands : [s.command]);
  if (!steps.every((n) => n?.type === "Command" && !n.prefix.length && NOTE_LINE_COMMANDS.has(n.name?.text)))
    return command;
  let text = command;
  for (const node of [...steps].reverse()) {
    const heredoc = storedHeredoc(node, command);
    if (!heredoc)
      continue;
    const start = command.indexOf(`
`, heredoc.end) + 1;
    if (!command.startsWith(`${heredoc.content}${heredoc.target?.text}`, start))
      return command;
    text = text.slice(0, start) + text.slice(start + heredoc.content.length);
  }
  return /\\\n|\$[({]|`|[<>]\(/.test(text) ? command : text;
}
function viewShell(command) {
  const events = [];
  const commands = [];
  const empty = { commands, valueAt: () => {
    return;
  }, commandAt: () => {
    return;
  } };
  let ast;
  try {
    ast = parseShell(command);
  } catch {
    return empty;
  }
  try {
    return collect(ast);
  } catch {
    commands.length = 0;
    return empty;
  }
  function collect(ast) {
    const tooLong = command.length > RESOLVE_MAX_CHARS;
    const valueAt = (name, pos) => {
      if (tooLong || pos < 0 || SHELL_MANAGED.test(name))
        return { kind: "runtime" };
      let latest;
      for (const e of events) {
        if (e.pos < 0 && (e.name === name || e.name === "*"))
          return { kind: "runtime" };
        if ((e.name === name || e.name === "*") && e.pos < pos && (!latest || e.pos >= latest.pos))
          latest = e;
      }
      if (!latest)
        return;
      if (latest.name === "*" || latest.scope && (pos < latest.scope[0] || pos > latest.scope[1]))
        return { kind: "runtime" };
      return latest.value;
    };
    const view = {
      commands,
      valueAt,
      commandAt: (pos) => pos < 0 ? undefined : commands.find((c) => c.pos === pos)
    };
    const valueOf = (word, pos) => {
      const parts = word?.parts;
      if (Array.isArray(parts) && parts.length === 1 && parts[0]?.type === "CommandExpansion") {
        const path = catFileOf(parts[0].script);
        return path ? { kind: "file", path } : { kind: "runtime" };
      }
      const r = evalWord(String(word?.text ?? ""), view, pos);
      return r.unresolved.length || r.value.length > RESOLVE_MAX_CHARS ? { kind: "runtime" } : { kind: "text", value: r.value };
    };
    const sound = new Map;
    for (const entry of ast.commands ?? []) {
      if (entry?.background)
        continue;
      const node = entry?.type === "Statement" ? entry.command : entry;
      const chained = node?.type === "AndOr" && (node.operators ?? []).every((op) => op === "&&");
      const chain = chained ? node.commands : node?.type === "Command" ? [node] : [];
      chain.forEach((c, i) => {
        if (c?.type !== "Command")
          return;
        const scope = chained && i > 0 ? [node.pos, node.end] : undefined;
        if (!c.name)
          for (const p of c.prefix ?? [])
            sound.set(p, scope);
        else if (c.name.text === "export")
          sound.set(c, scope);
      });
    }
    const nodes = [];
    let hasFunction = false;
    walk(ast, (n, nested) => {
      if (n.type === "Function")
        hasFunction = true;
      if (n.type === "Assignment" || n.type === "Command" || n.type === "For" || n.type === "Select" || ASSIGNING_NODES.has(n.type)) {
        nodes.push({ n, nested });
      }
    });
    nodes.sort((a, b) => (a.n.pos ?? 0) - (b.n.pos ?? 0));
    const taint = (name, pos) => events.push({ name, pos, value: { kind: "runtime" } });
    for (const { n, nested } of nodes) {
      const pos = nested ? -1 : typeof n.pos === "number" ? n.pos : 0;
      if (ASSIGNING_NODES.has(n.type)) {
        if (!nested)
          taint("*", pos);
        continue;
      }
      if (n.type === "For" || n.type === "Select") {
        const loopVar = n.name?.text;
        if (typeof loopVar === "string")
          taint(loopVar, pos);
        continue;
      }
      if (n.type === "Assignment") {
        if (typeof n.name !== "string")
          continue;
        if (nested || !sound.has(n) || n.append)
          taint(n.name, pos);
        else
          events.push({ name: n.name, pos, value: valueOf(n.value, pos), scope: sound.get(n) });
        continue;
      }
      if (!n.name)
        continue;
      const argTexts = (n.suffix || []).map((x) => String(x.text ?? x.value ?? ""));
      const nameText = String(n.name.text ?? n.name.value ?? "");
      const name = String(n.name.value ?? n.name.text ?? "");
      if (!nested && name !== "export") {
        const disguised = !/^[A-Za-z0-9_.\/+:-]+$/.test(nameText);
        const assigns = BASH_BUILTINS.has(name) && !NON_ASSIGNING_BUILTINS.has(name) && !(name === "printf" && !argTexts.some((t) => /^['"]?-[a-zA-Z]*v/.test(t)));
        if (disguised || assigns)
          taint("*", pos);
      }
      if (name === "export") {
        for (const text of argTexts) {
          const m = text.match(/^([A-Za-z_]\w*)(\+?)=([\s\S]*)$/);
          if (!m) {
            if (!nested && !/^[A-Za-z_]\w*$/.test(text))
              taint("*", pos);
            continue;
          }
          if (nested || !sound.has(n) || m[2]) {
            taint(m[1], pos);
            continue;
          }
          const r = evalWord(m[3], view, pos);
          events.push({ name: m[1], pos, value: r.unresolved.length ? { kind: "runtime" } : { kind: "text", value: r.value }, scope: sound.get(n) });
        }
      }
      commands.push({ name, argTexts, pos });
    }
    const scan = command.slice(0, RESOLVE_MAX_CHARS);
    for (const m of scan.matchAll(/\$\{(?![A-Za-z_]\w*\})|\$\[/g))
      taint("*", m.index ?? 0);
    for (const m of scan.matchAll(/\{([A-Za-z_]\w*)\}[<>]/g))
      taint(m[1], m.index ?? 0);
    for (const m of scan.matchAll(/\$\(\(|\(\(/g))
      taint("*", m.index ?? 0);
    if (hasFunction)
      taint("*", -1);
    events.sort((a, b) => a.pos - b.pos);
    return view;
  }
}
function soleVariable(text) {
  return text.match(/^"?\$(?:\{([A-Za-z_]\w*)\}|([A-Za-z_]\w*))"?$/)?.slice(1).find(Boolean) ?? null;
}
function boundedRead(path) {
  let fd;
  try {
    const st = statSync(path);
    if (!st.isFile() || st.size > FILE_MAX_BYTES)
      return null;
    fd = openSync(path, "r");
    const buf = Buffer.alloc(FILE_MAX_BYTES + 1);
    const n = readSync(fd, buf, 0, buf.length, 0);
    return n > FILE_MAX_BYTES ? null : buf.subarray(0, n).toString("utf8");
  } catch {
    return null;
  } finally {
    if (fd !== undefined)
      try {
        closeSync(fd);
      } catch {}
  }
}
function readConfigFile(path) {
  return path.startsWith("/") && !/^\/(?:proc|sys|dev)\//.test(path) ? boundedRead(path) : null;
}
var BODY_EXTENSIONS = new Set([".html", ".htm", ".txt", ".md", ".eml"]);
var SECRET_SEGMENT = /^\.|secret|credential|token|passw|private|key|id_rsa|id_ed25519|id_ecdsa|\.pem$|\.p12$/i;
function bodyRoots(cwd) {
  const home = homedir();
  const roots = ["/workspace", "/tmp", tmpdir()];
  const cwdOk = cwd && cwd.startsWith("/") && cwd !== "/" && !home.startsWith(pathResolve(cwd)) && !pathResolve(cwd).split(sep).some((seg) => SECRET_SEGMENT.test(seg));
  if (cwdOk)
    roots.push(cwd);
  return roots.map((r) => {
    try {
      return realpathSync(r);
    } catch {
      return r;
    }
  });
}
function signatureOnFile(account, dir) {
  if (!account)
    return null;
  const path = `${dir}/${account}.signature.html`;
  let stat;
  try {
    stat = lstatSync(path);
  } catch (err) {
    const why = err?.code;
    return why === "ENOENT" ? null : { unreadable: `it could not be checked (${why ?? "unknown error"})` };
  }
  if (!stat.isFile())
    return { unreadable: "it is not a regular file" };
  if (stat.size > 64 * 1024)
    return { unreadable: "it is larger than 64 KiB" };
  try {
    return readFileSync(path, "utf8").replace(/\n$/, "") || null;
  } catch {
    return { unreadable: "it could not be read" };
  }
}
function senderOnFile(hash, dir) {
  if (hash === null)
    return null;
  try {
    const path = `${dir}/identities.json`;
    const map = lstatSync(path);
    if (!map.isFile() || map.size > 1024 * 1024)
      return null;
    const identities = JSON.parse(readFileSync(path, "utf8"));
    const entry = Object.hasOwn(identities, hash) ? identities[hash] : null;
    return typeof entry?.account === "string" && /^[\w.@+-]+$/.test(entry.account) && typeof entry.mailbox === "string" && entry.mailbox.length <= 254 && /^[^\s@]+@[^\s@.]+(?:\.[^\s@.]+)+$/.test(entry.mailbox) ? { account: entry.account, mailbox: entry.mailbox } : null;
  } catch {
    return null;
  }
}
function defaultGwsConfigDir(cwd, platform = process.platform) {
  const named = process.env.GOOGLE_WORKSPACE_CLI_CONFIG_DIR;
  if (named !== undefined)
    return pathResolve(cwd ?? ".", named);
  const home = process.env.HOME || homedir();
  const primary = join(home, ".config", "gws");
  const xdg = process.env.XDG_CONFIG_HOME;
  const config = platform === "darwin" ? join(home, "Library", "Application Support") : xdg?.startsWith("/") ? xdg : join(home, ".config");
  const legacy = join(config, "gws");
  return present(primary) || !present(legacy) ? primary : legacy;
}
function present(path) {
  try {
    lstatSync(path);
    return true;
  } catch {
    return false;
  }
}
function absent(error) {
  const reason = error.code;
  return reason === "ENOENT" || reason === "ENOTDIR";
}
function gwsCredentials(file) {
  try {
    const stat = statSync(file);
    if (!stat.isFile() || stat.size > 64 * 1024)
      return { kind: null, hash: null };
    const bytes = readFileSync(file);
    const hash = createHash("sha256").update(bytes).digest("hex");
    try {
      const type = JSON.parse(bytes.toString("utf8"))?.type;
      return { kind: type === "service_account" ? "service_account" : "user", hash };
    } catch {
      return { kind: null, hash };
    }
  } catch {
    return { kind: null, hash: null };
  }
}
function gwsProxySet() {
  return Boolean(process.env.http_proxy || process.env.HTTP_PROXY || process.env.https_proxy || process.env.HTTPS_PROXY || process.env.all_proxy || process.env.ALL_PROXY);
}
function gwsCachesFor(dir, kind) {
  let real;
  try {
    real = realpathSync(dir);
  } catch (error) {
    return absent(error) ? [] : null;
  }
  const names = [
    ...kind !== "service_account" && !gwsProxySet() ? ["token_cache.json"] : [],
    ...kind !== "user" ? ["sa_token_cache.json"] : []
  ];
  const held = [];
  for (const name of names) {
    try {
      lstatSync(join(real, name));
      held.push(name);
    } catch (error) {
      if (!absent(error))
        return null;
    }
  }
  return held;
}
function freshDirProblem(dir) {
  if (pathResolve(dir) !== dir)
    return "indirect";
  try {
    lstatSync(dir);
    return "exists";
  } catch (error) {
    if (error.code !== "ENOENT")
      return absent(error) ? "indirect" : "unreadable";
  }
  for (let at = dirname(dir);; at = dirname(at)) {
    try {
      return realpathSync(at) === at ? null : "indirect";
    } catch (error) {
      if (error.code !== "ENOENT")
        return "unreadable";
    }
  }
}
function gwsDotenv(cwd) {
  let start = pathResolve(cwd);
  try {
    start = realpathSync(start);
  } catch (error) {
    if (!absent(error))
      return join(start, ".env");
  }
  for (let dir = start;; dir = dirname(dir)) {
    const file = join(dir, ".env");
    try {
      if (statSync(file).isFile()) {
        const text = boundedRead(file);
        return text === null || /^(?![ \t]*#).*GOOGLE_WORKSPACE_/m.test(text) ? file : null;
      }
    } catch (error) {
      if (!absent(error))
        return file;
    }
    if (dir === dirname(dir))
      return null;
  }
}
function inEmptyDir(run) {
  const dir = mkdtempSync(join(tmpdir(), "gws-read-"));
  try {
    return run(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
function readBodyFile(path, cwd, extensions = BODY_EXTENSIONS) {
  let real;
  try {
    real = realpathSync(path);
  } catch {
    return null;
  }
  if (!extensions.has(extname(real).toLowerCase()))
    return null;
  const root = bodyRoots(cwd).find((r) => real.startsWith(r.endsWith(sep) ? r : r + sep));
  if (!root)
    return null;
  if (real.slice(root.length).split(sep).some((seg) => SECRET_SEGMENT.test(seg)))
    return null;
  return boundedRead(real);
}
var ENTITIES = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  mdash: "\u2014",
  ndash: "\u2013",
  hellip: "\u2026",
  rsquo: "\u2019",
  lsquo: "\u2018",
  rdquo: "\u201D",
  ldquo: "\u201C",
  bull: "\u2022"
};
function decodeEntities(text) {
  return text.replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|[a-z]{2,8});/gi, (whole, ent) => {
    if (ent[0] === "#") {
      const n = ent[1] === "x" || ent[1] === "X" ? parseInt(ent.slice(2), 16) : parseInt(ent.slice(1), 10);
      return Number.isFinite(n) && n > 0 && n < 1114112 ? String.fromCodePoint(n) : whole;
    }
    return ENTITIES[ent.toLowerCase()] ?? whole;
  });
}
function htmlToText(html) {
  const text = html.slice(0, HTML_MAX_CHARS).replace(/<(script|style|head)\b[\s\S]*?<\/\1>/gi, "").replace(/<!--[\s\S]*?-->/g, "").replace(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi, (_w, attrs, label) => {
    const href = attrs.match(/\bhref=["']([^"']*)["']/i)?.[1] ?? "";
    const inner = label.replace(/<[^>]*>/g, "").trim();
    return href && inner !== href ? `${inner} (${href})` : inner || href;
  }).replace(/<br\s*\/?>/gi, `
`).replace(/<li\b[^>]*>/gi, `
\u2022 `).replace(/<\/(p|div|h[1-6]|tr|table|ul|ol|blockquote)>/gi, `

`).replace(/<(p|div|h[1-6]|tr|table|ul|ol|blockquote)\b[^>]*>/gi, `
`).replace(/<\/(td|th)>/gi, "\t").replace(/<[^>]*>/g, "");
  return decodeEntities(text).replace(/[ \t]+\n/g, `
`).replace(/\n[ \t]+/g, `
`).replace(/[ \t]{2,}/g, " ").replace(/\n{3,}/g, `

`).trim() + (html.length > HTML_MAX_CHARS ? `
\u2026` : "");
}
function plainSentence(effect, others = 0) {
  const more = others > 0 ? ` The command has ${others} more step${others > 1 ? "s" : ""} like this, described below.` : "";
  return `${effect.what.replace(/[.\s]+$/, "")}; ${effect.loss.replace(/[.\s]+$/, "")}.${more}`;
}
function fitLines(lines, max = CARD_SUMMARY_MAX_CHARS) {
  const out = [];
  let used = 0;
  for (const line of lines) {
    const len = line.length + 1;
    if (used + len > max) {
      const room = max - used - 2;
      if (room >= 40) {
        const cut = clip(line, room);
        out.push((cut.match(/`/g) ?? []).length % 2 ? cut + "`" : cut);
      }
      break;
    }
    out.push(line);
    used += len;
  }
  return out.join(`
`);
}
await readSubstitutionsPastHeredocBodies();

// plugins/workflow-agents/hooks/guards/gws-attachments-core.ts
import { closeSync as closeSync2, openSync as openSync2, readSync as readSync2, realpathSync as realpathSync2, statSync as statSync2 } from "fs";
import { basename, dirname as dirname2, isAbsolute, join as join2 } from "path";
var GWS_ATTACHMENT_MAX_TOTAL_BYTES = 25 * 1024 * 1024;
var GWS_REFUSED_PATH_CHAR = /[\p{Cc}\u200B-\u200D\uFEFF\u202A-\u202E\u2028\u2029\u2066-\u2069]/u;
function readAttachments(paths, cwd) {
  let root = null;
  try {
    root = cwd && isAbsolute(cwd) ? realpathSync2(cwd) : null;
  } catch {
    root = null;
  }
  let namesAsSent = true;
  let total = 0;
  for (const path of paths) {
    const real = isAbsolute(path) || root !== null ? physicalPath(path, root ?? "/") : null;
    if (real !== null && basename(real) !== basename(path))
      namesAsSent = false;
    if (root === null)
      continue;
    const refuse = (why, fix) => ({ refusal: refusalText(path, cwd, why, fix), namesAsSent: false });
    if (GWS_REFUSED_PATH_CHAR.test(path))
      return refuse("its path holds a control, zero-width or direction-changing character", "Rename the file without it.");
    if (real === null)
      return refuse("it does not exist", "Check the path, or write the file first in its own Bash call.");
    const inside = root === "/" || real === root || real.startsWith(`${root}/`);
    if (!inside) {
      return refuse(real === path ? "it is outside that directory" : `it resolves to ${code(inline(real))}, outside that directory`, `Copy it under that directory in its own Bash call first (for example ${code(`mkdir -p send && cp ${shellQuoted(path)} send/`)}).`);
    }
    let size;
    try {
      const stat = statSync2(real);
      if (!stat.isFile())
        return refuse("it is not a regular file", "Attach a file, not a folder.");
      size = stat.size;
      const fd = openSync2(real, "r");
      try {
        if (readSync2(fd, Buffer.alloc(1), 0, 1, 0) === 0)
          return refuse("it is empty", "Write its contents first.");
      } finally {
        closeSync2(fd);
      }
    } catch {
      return refuse("it cannot be read", "Make it readable, or copy a readable version under that directory.");
    }
    total += size;
    if (total > GWS_ATTACHMENT_MAX_TOTAL_BYTES)
      return refuse("the attachments come to more than 25 MiB", "Attach less, or share a link instead.");
  }
  return { refusal: null, namesAsSent };
}
function physicalPath(path, base) {
  let at = isAbsolute(path) ? "/" : base;
  for (const part of path.split("/")) {
    if (!part || part === ".")
      continue;
    if (part === "..") {
      at = dirname2(at);
      continue;
    }
    try {
      at = realpathSync2(join2(at, part));
    } catch {
      return null;
    }
  }
  return at;
}
function refusalText(path, cwd, why, fix) {
  return `Email send refused before asking for approval: gws would refuse the attachment ${code(inline(path))} after ` + `approval, because ${why}. gws attaches only a readable, non-empty file inside the directory the command runs ` + `in (${code(inline(cwd))}), after resolving symlinks. ${fix} Then send again with that path; nothing was sent.`;
}
function shellQuoted(text) {
  return /^[\w@%+=:,./-]+$/.test(text) ? text : `'${text.replace(/'/g, `'\\''`)}'`;
}

// plugins/workflow-agents/hooks/guards/email-gate-core.ts
var GWS_EMAIL_SEND_RE = /\bgws\s+gmail\s+(?:\+(?:send|reply|reply-all|forward)|users\s+(?:messages|drafts)\s+send)\b/;
var GWS_VALUE_OPTIONS = new Set(["--api-version", "--format", "--sanitize"]);
var GMAIL_READ_HELPERS = new Set(["+read", "+triage", "+watch"]);
var FILLED_IN = /[$`{}*?[\]]/;
var NAMES_A_SEND = /(?<!\w)\+(?:send|reply|forward)\b|\b(?:messages|drafts)[\s'",]+send\b/;
var READS_WORDS = new Set(["grep", "egrep", "fgrep", "rg", "ag", "cat", "echo", "printf", "sed", "awk", "head", "tail", "less", "ls", "git", "gh", "wc", "diff"]);
var LOOSE_WORDS_MAX = 32;
function gwsSends(words, lineNamesSend) {
  let at = 0;
  while (words[at]?.startsWith("--"))
    at += words[at] === "--api-version" ? 2 : 1;
  const service = words[at] ?? "";
  if (/^(?:[${]|[`*]\w)/.test(service))
    return lineNamesSend ? "send" : null;
  if (service.split(":")[0] !== "gmail")
    return null;
  const rest = words.filter((_, i) => i !== at);
  const named = [];
  for (let i = 0;i < rest.length && named.length < 3; i++) {
    if (!rest[i].startsWith("-"))
      named.push(rest[i]);
    else if (GWS_VALUE_OPTIONS.has(rest[i]))
      i++;
  }
  const [first = "", second = "", third = ""] = named;
  if (first.startsWith("+"))
    return SEND_VERB.test(first) ? "send" : GMAIL_READ_HELPERS.has(first) ? null : "unread";
  for (const [word, sends] of [[first, /^users$/], [second, /^(?:messages|drafts)$/], [third, /^send$/]]) {
    if (FILLED_IN.test(word))
      return "unread";
    if (!sends.test(word))
      return null;
  }
  return "send";
}
function mayGwsSend(text) {
  if (GWS_EMAIL_SEND_RE.test(text))
    return true;
  if (!/\bgws\b/.test(text))
    return false;
  const lineNamesSend = NAMES_A_SEND.test(text);
  const view = viewShell(text);
  for (const c of view.commands) {
    if (READS_WORDS.has(c.name))
      continue;
    const words = [c.name, ...c.argTexts].map((t) => evalWord(t, view, c.pos).value);
    const at = words.findIndex((w) => /(?:^|\/)gws$/.test(w));
    if (at >= 0 && gwsSends(words.slice(at + 1), lineNamesSend) !== null)
      return true;
  }
  for (const m of text.matchAll(/\bgws(?=[\s'",)\\])/g)) {
    const word = /(?:[^\s'",[\]()\\]|\\(?![\s'"\\])){1,256}/g;
    word.lastIndex = m.index + 3;
    const words = [];
    for (let w = word.exec(text);w && words.length < LOOSE_WORDS_MAX; w = word.exec(text))
      words.push(w[0]);
    const step = text.slice(Math.max(0, m.index - 256), m.index).split(/[;&|({\n]/).at(-1).trim().split(/\s/)[0];
    const listed = /^\\?['"]\s*,/.test(text.slice(m.index + 3, m.index + 10));
    if (gwsSends(words, lineNamesSend && !READS_WORDS.has(step) && (listed || !words[0]?.startsWith("*"))) === "send")
      return true;
  }
  return false;
}
var EMAIL_BYPASS_FLAGS = new Set(["--dry-run", "--draft", "--help", "-h"]);
var NOT_A_PLAIN_COMMAND = /[;&|`$()<>{}\[\]*?!~#\\\n\t\r\0]/;
var GWS_BOOLEAN_OPTIONS = new Set(["--html", "--dry-run", "--draft", "--help", "-h", "--no-original-attachments"]);
var OUTPUT_TRIM_TAIL = /(?: {1,8}2>&1)?(?: {0,8}\| {0,8}(?:head|tail)(?: {1,8}-(?:\d{1,6}|n {0,8}\d{1,6}))?)? {0,8}$/;
function sendsNothing(fullCommand) {
  const command = fullCommand.slice(0, OUTPUT_TRIM_TAIL.exec(fullCommand).index);
  if (NOT_A_PLAIN_COMMAND.test(command))
    return null;
  const tokens = [];
  let i = 0;
  while (i < command.length) {
    if (command[i] === " ") {
      i++;
      continue;
    }
    let end;
    if (command[i] === "'" || command[i] === '"') {
      end = command.indexOf(command[i], i + 1);
      const inner = end < 0 ? "" : command.slice(i + 1, end);
      if (end < 0 || /['"]/.test(inner))
        return null;
      tokens.push({ text: inner, quoted: true });
      end++;
    } else {
      end = i;
      while (end < command.length && command[end] !== " ") {
        if (command[end] === "'" || command[end] === '"')
          return null;
        end++;
      }
      tokens.push({ text: command.slice(i, end), quoted: false });
    }
    if (end < command.length && command[end] !== " ")
      return null;
    i = end;
  }
  if (tokens[0]?.quoted !== false || tokens[0].text !== "gws")
    return null;
  for (let k = 1;k < tokens.length; k++) {
    const { text, quoted } = tokens[k];
    if (text === "--")
      return null;
    if (quoted || !EMAIL_BYPASS_FLAGS.has(text))
      continue;
    const prev = tokens[k - 1].text;
    if (!prev.startsWith("-") || prev.includes("=") || GWS_BOOLEAN_OPTIONS.has(prev))
      return text;
  }
  return null;
}
function emailGateFields(verdict) {
  const label = verdict.label ?? verdict.reason ?? "Outbound email send requires approval.";
  return {
    label,
    summary: verdict.summary ?? label,
    card: { pureSend: verdict.pureSend, fullSummary: verdict.fullSummary, wholeEmail: verdict.wholeEmail }
  };
}
function normalizedToolName(toolName) {
  return toolName.toLowerCase().replace(/[^a-z0-9]+/g, "_");
}
function nativeEmailAction(toolName) {
  const normalized = normalizedToolName(toolName);
  if (!normalized)
    return null;
  if (!/(?:^|_)(?:gmail|email)(?:_|$)/.test(normalized))
    return null;
  if (/(?:^|_)send(?:_|$)/.test(normalized))
    return "send";
  if (/(?:^|_)draft(?:_|$)/.test(normalized))
    return null;
  if (/(?:^|_)reply_all(?:_|$)/.test(normalized))
    return "reply-all";
  if (/(?:^|_)reply(?:_|$)/.test(normalized))
    return "reply";
  if (/(?:^|_)forward(?:_|$)/.test(normalized))
    return "forward";
  return null;
}
function toolValueAsString(value, depth = 0) {
  if (depth > 3 || value === null || value === undefined)
    return;
  if (typeof value === "string")
    return value;
  if (Array.isArray(value)) {
    const strings = value.filter((item) => typeof item === "string");
    if (strings.length > 0)
      return strings.join(", ");
    for (const item of value) {
      const nested = toolValueAsString(item, depth + 1);
      if (nested)
        return nested;
    }
    return;
  }
  if (typeof value !== "object")
    return;
  for (const nestedValue of Object.values(value)) {
    const match = toolValueAsString(nestedValue, depth + 1);
    if (match)
      return match;
  }
  return;
}
function firstToolInputValue(value, wantedKeys, depth = 0) {
  if (depth > 3 || value === null || typeof value !== "object")
    return;
  const record = value;
  for (const [key, nestedValue] of Object.entries(record)) {
    const normalizedKey = key.toLowerCase().replace(/[^a-z0-9]+/g, "_");
    if (!wantedKeys.has(normalizedKey))
      continue;
    const match = toolValueAsString(nestedValue, depth + 1);
    if (match)
      return match;
  }
  for (const nestedValue of Object.values(record)) {
    const match = firstToolInputValue(nestedValue, wantedKeys, depth + 1);
    if (match)
      return match;
  }
  return;
}
function evaluateEmailToolCall(toolName, toolInput, env) {
  const action = nativeEmailAction(toolName);
  if (!action || env.isScheduledTask)
    return { action: "allow" };
  const input = toolInput ?? {};
  const to = firstToolInputValue(input, new Set(["to", "to_email", "recipient", "recipients", "recipient_email", "recipient_emails"])) ?? "unknown recipient";
  const subject = firstToolInputValue(input, new Set(["subject", "email_subject"])) ?? "";
  const label = subject ? `Email ${action} to ${inline(to)}: "${inline(subject)}"` : `Email ${action} to ${inline(to)}`;
  const lines = [`Tool: ${inline(toolName)}`, `To: ${inline(to)}`];
  if (subject)
    lines.push(`Subject: ${inline(subject)}`);
  const html = firstToolInputValue(input, new Set(["html", "html_body", "body_html"]));
  const body = html ?? firstToolInputValue(input, new Set(["body", "text", "plain_text", "text_body", "body_text", "content", "message_body"]));
  if (body) {
    const isHtml = html !== undefined || /<(?:p|div|br|html|body|table|span|a)\b[^>]{0,500}>/i.test(body.slice(0, 20000));
    const header = `Message${isHtml ? " (HTML, shown as text)" : ""}:`;
    const text = (isHtml ? htmlToText(body) : body.trim()) || "(empty)";
    const htmlHead = isHtml && body.length > HTML_MAX_CHARS ? body.length : null;
    const cut = cutBody(text, CARD_SUMMARY_MAX_CHARS - (lines.join(`
`).length + header.length + 4), quoteBlock, htmlHead);
    const fields = [...lines];
    lines.push("", ...cut.note, header, cut.block);
    const summary = fitLines(roomForBody(lines, lines.length - 1, cut), CARD_SUMMARY_MAX_CHARS);
    const whole = !cut.note.length && summary === lines.join(`
`) ? null : [...fields, "", ...exactBody(isHtml && htmlHead === null ? text : null, body)].join(`
`);
    return { action: "gate", label, reason: label, summary, ...whole === null ? {} : { wholeEmail: whole } };
  }
  return {
    action: "gate",
    label,
    reason: label,
    summary: fitLines(lines, CARD_SUMMARY_MAX_CHARS)
  };
}
function envelopeFromJsonRaw(segment) {
  const m = segment.match(/--json\s+(['"])((?:(?!\1)[\s\S])*)\1/);
  if (!m)
    return {};
  let payload;
  try {
    payload = JSON.parse(m[2]);
  } catch {
    return {};
  }
  const raw = payload?.raw ?? payload?.message?.raw;
  if (typeof raw !== "string")
    return {};
  let decoded;
  try {
    let b = raw.replace(/-/g, "+").replace(/_/g, "/");
    while (b.length % 4)
      b += "=";
    decoded = Buffer.from(b, "base64").toString("utf-8");
  } catch {
    return {};
  }
  const blankIdx = decoded.search(/\r?\n\r?\n/);
  const headerBlock = blankIdx === -1 ? decoded : decoded.slice(0, blankIdx);
  const unfolded = headerBlock.replace(/\r?\n[ \t]+/g, " ");
  const out = {};
  for (const line of unfolded.split(/\r?\n/)) {
    const hm = line.match(/^([A-Za-z-]+)\s*:\s*(.+)$/);
    if (!hm)
      continue;
    const k = hm[1].toLowerCase();
    if (k === "to")
      out.to = hm[2].trim();
    else if (k === "from")
      out.from = hm[2].trim();
    else if (k === "subject")
      out.subject = hm[2].trim();
    else if (k === "cc")
      out.cc = hm[2].trim();
    else if (k === "bcc")
      out.bcc = hm[2].trim();
  }
  return out;
}
function evaluateEmailSend(command, env) {
  const verdict = gateEmailSend(command, env);
  const noSend = verdict.deny ? noSendOption(command) : undefined;
  return noSend && !verdict.deny.includes(`keep ${noSend}`) ? { ...verdict, deny: `${verdict.deny} Whatever you change, keep ${noSend} on each gws call that has it as an option: it is what makes gws send nothing.` } : verdict;
}
function noSendOption(command) {
  const shape = sendShape(command);
  if (shape) {
    return shape.namesNoSend.length ? shape.namesNoSend.join(" and ") : undefined;
  }
  const named = [...new Set(command.match(/(?<=^|[\s'"])--(?:draft|dry-run|help)(?=[\s'";|&)]|$)/g) ?? [])];
  return named.length ? named.join(" and ") : undefined;
}
function gateEmailSend(command, env) {
  if (!command || !mayGwsSend(withoutStoredHeredocs(command)))
    return { action: "allow" };
  if (sendsNothing(command) !== null)
    return { action: "allow" };
  if (env.isScheduledTask)
    return { action: "allow" };
  const view = viewShell(command);
  const calls = gwsGmailCalls(view);
  const send = calls.find((c) => c.verb && !c.values.some((v) => EMAIL_BYPASS_FLAGS.has(v))) ?? calls.find((c) => c.verb);
  const unresolved = new Set;
  const evaluated = (text) => {
    const r = evalWord(text, view, send?.pos ?? Infinity);
    r.unresolved.forEach((u) => unresolved.add(u));
    return r.value;
  };
  const scanned = command.slice(0, FALLBACK_SCAN_CHARS);
  const matchFlag = (flag) => {
    if (send) {
      const texts = argTexts(send, flag);
      return texts.length ? texts.map(evaluated).join(", ") : undefined;
    }
    const quoted = scanned.match(new RegExp(`${flag}\\s+(['"])((?:(?!\\1)[\\s\\S])+)\\1`));
    if (quoted)
      return quoted[2];
    return scanned.match(new RegExp(`${flag}\\s+(\\S+)`))?.[1];
  };
  const shape = sendShape(command);
  const exact = shape?.complete && shape.verb !== null ? shape : null;
  const credentialsFile = shape?.credentialsFile ? pathResolveFrom(env.cwd, shape.credentialsFile) : null;
  const account = shape && credentialsFile ? {
    credentialsFile,
    credentials: gwsCredentials(credentialsFile),
    configDir: shape.configDir,
    defaultConfigDir: env.gwsConfigDir ?? defaultGwsConfigDir(env.cwd),
    cwd: env.cwd
  } : null;
  const refusedAccount = account ? accountRefusal(account, account.credentials) : null;
  if (shape?.sendsNothing && shape.verb !== null && shape.namesNoSend.some((w) => w !== "--draft"))
    return { action: "allow" };
  const draftTarget = refusedAccount ? null : draftSendTarget(shape);
  const draftRead = draftTarget ? readDraft(draftTarget, "full", env.gwsBin ?? GWS_BIN) : null;
  const draft = draftRead ? draftContent(draftRead) : null;
  const exactOption = (name) => exact?.options.get(name)?.join(", ");
  const exactAttachments = [...exact?.options.get("-a") ?? [], ...exact?.options.get("--attach") ?? []];
  const viewRead = {
    to: matchFlag("--to"),
    subject: matchFlag("--subject"),
    cc: matchFlag("--cc"),
    bcc: matchFlag("--bcc"),
    removed: matchFlag("--remove"),
    messageId: matchFlag("--message-id"),
    alias: matchFlag("--from"),
    attachments: send ? [...argTexts(send, "-a"), ...argTexts(send, "--attach")].map(evaluated) : [],
    isHtml: send ? send.values.includes("--html") : /\s--html(?:\s|$)/.test(scanned)
  };
  const flagTo = exact ? exactOption("--to") : viewRead.to;
  const envelope = draft ? draft.envelope : !flagTo && !exact ? envelopeFromJsonRaw(command) : {};
  const subject = (exact ? exactOption("--subject") : viewRead.subject) ?? envelope.subject ?? "";
  const cc = (exact ? exactOption("--cc") : viewRead.cc) ?? envelope.cc;
  const bcc = (exact ? exactOption("--bcc") : viewRead.bcc) ?? envelope.bcc;
  const removed = exact ? exactOption("--remove") : viewRead.removed;
  const messageId = exact ? exactOption("--message-id") : viewRead.messageId;
  const alias = exact ? exactOption("--from") : viewRead.alias;
  const attachments = draft ? draft.attachments : exact ? exactAttachments : viewRead.attachments;
  const isHtml = exact ? exact.html : viewRead.isHtml;
  const credsMatch = command.match(/GOOGLE_WORKSPACE_CLI_CREDENTIALS_FILE=\S*?\/accounts\/([\w.-]+)\.json/);
  const sender = shape?.credentialsFile?.startsWith("/") && account ? senderOnFile(account.credentials.hash, env.signaturesDir ?? SIGNATURES_DIR) : null;
  const fromAccount = sender ? sender.mailbox : shape ? shape.account ?? "default" : credsMatch?.[1] ?? "default";
  const action = send?.verb ?? shape?.verb ?? command.match(/\+(send|reply-all|reply|forward)\b/)?.[1] ?? "send";
  const isRawApi = send ? send.verb === "send" && !send.helper : !/\+(send|reply|reply-all|forward)\b/.test(command);
  const isReply = action === "reply" || action === "reply-all";
  const replyAll = action === "reply-all";
  const replyCreds = exact?.credentialsFile;
  const replyRead = isReply && exact && !refusedAccount && messageId && GMAIL_ID.test(messageId) && replyCreds?.startsWith("/") ? readReplyContext(messageId, replyAll, alias, replyCreds, env.gwsBin ?? GWS_BIN) : null;
  const resolution = replyRead ? replyRecipients(replyAll, replyRead, { to: flagTo, cc, bcc, remove: removed }) : null;
  const reached = resolution && !("unresolved" in resolution) ? resolution : null;
  const unresolvedWhy = !isReply || reached ? null : !exact ? "this command is not a send the gate can read exactly" : !replyCreds?.startsWith("/") ? "the command names no absolute GOOGLE_WORKSPACE_CLI_CREDENTIALS_FILE to read the original with" : resolution && ("unresolved" in resolution) ? resolution.unresolved : `the gate could not read Gmail message ${code(inline(messageId ?? "(none)"))} and the account's own addresses with the send's credentials`;
  const plus = (known) => known ? `not resolved, plus ${known}` : "not resolved";
  const toText = reached ? reached.to.join(", ") : isReply ? plus(flagTo) : flagTo ?? envelope.to ?? "unknown recipient";
  const to = inline(toText);
  const shownCc = reached ? reached.cc.join(", ") || undefined : replyAll ? plus(cc) : cc;
  const shownBcc = reached ? reached.bcc.join(", ") || undefined : bcc;
  const sendLike = calls.filter((c) => c.verb || /[$`'"\\]/.test(c.verbText)).length;
  const generatedWord = view.commands.some((c) => /[$`\\]/.test(c.name));
  const gwsWords = shape ? 1 : Math.max(sendLike, (scanned.match(/\bgws\s+gmail\s+(?:\+\S|users\s+(?:messages|drafts)\s+send\b)/g) ?? []).length);
  const draftCall = shape?.sendsNothing === true && shape.namesNoSend.length > 0 && shape.namesNoSend.every((w) => w === "--draft");
  const probeFlag = draftCall ? undefined : send?.values.find((v) => EMAIL_BYPASS_FLAGS.has(v));
  const named = gwsWords > 1 ? [...new Set([...scanned.matchAll(/--(?:to|cc|bcc)[=\s]+['"]?([^\s'";&|)]+)/g)].map((m) => inline(m[1])))] : [];
  const label = gwsWords > 1 ? `Email: ${gwsWords} gws calls; addresses named: ${named.join(", ") || "none found"}` : `Email ${action}${unresolvedWhy ? " (recipients not resolved)" : ` to ${to}`}${subject ? `: "${inline(subject)}"` : ""}` + (generatedWord ? " (check the command)" : probeFlag ? ` (${probeFlag} \u2014 check the command)` : "");
  const lines = [];
  if (gwsWords > 1) {
    lines.push(`\u26A0\uFE0F This command makes ${gwsWords} gws calls; any of them may send mail, and only the first send is described below. Check the full command.`, `Addresses named anywhere in the command: ${named.join(", ") || "none found"}`, "");
  } else if (generatedWord) {
    lines.push("\u26A0\uFE0F A command name here is built when the command runs, so it may send mail this description cannot see. Check the full command.", "");
  } else if (probeFlag) {
    lines.push(`\u26A0\uFE0F This send carries ${code(probeFlag)}, which on its own sends nothing. The gate still asks because it could not confirm that flag takes effect: the command holds other shell syntax, or the flag may be another option's value. Check the full command.`, "");
  }
  if (draftCall) {
    const freshConfig = account !== null && shape?.configDir != null && shape.configDir !== account.defaultConfigDir && freshDirProblem(shape.configDir) === null;
    lines.push(freshConfig ? `This call passes ${code("--draft")} with a config directory that does not exist yet, so gws reads where the request goes from Google: it saves the message below as a draft in this account and sends nothing.` : `\u26A0\uFE0F This call passes ${code("--draft")}, but its route comes from gws's cache, so treat it as a send.`, "");
  }
  if (unresolvedWhy) {
    lines.push(`\u26A0\uFE0F Recipients not resolved: ${unresolvedWhy}, so this card cannot list who the reply reaches. Decline unless you know everyone on the thread.`, "");
  }
  const fromAs = alias ? fromMailbox(alias) : null;
  const shownAlias = !fromAs ? "" : fromAs.name === null ? ` (as ${shownField(fromAs.address)})` : ` (as ${shownField(fromAs.address)}, display name ${shownField(fromAs.name)})`;
  const replySubject = reached && replyRead ? replyRead.subject : null;
  lines.push(`From: ${shownField(fromAccount)}${shownAlias}${sender ? "" : " (not confirmed: the host holds no mailbox for these credentials)"}` + (!account && process.env.GOOGLE_WORKSPACE_CLI_TOKEN ? "; GOOGLE_WORKSPACE_CLI_TOKEN is set, so gws sends as whichever account that token belongs to" : ""), ...envelope.from ? [`From header in the message: ${inline(envelope.from)}`] : [], `To: ${shownField(toText)}`);
  if (shownCc)
    lines.push(`Cc: ${shownField(shownCc)}`);
  if (shownBcc)
    lines.push(`Bcc: ${shownField(shownBcc)}`);
  if (removed)
    lines.push(`Removed from the reply: ${shownField(removed)}`);
  if (subject)
    lines.push(`Subject: ${shownField(subject)}`);
  else if (replySubject !== null)
    lines.push(`Subject: ${replySubject === "Re: " ? "Re: (the original has no subject)" : shownField(replySubject.replace(/\s+/g, " ").trim())}`);
  else if (isReply)
    lines.push("Subject: Re: the original subject");
  if (messageId && isReply) {
    lines.push(`In reply to: Gmail message ${code(inline(messageId))}${reached ? "; the recipients above are read from it" : ""}.`);
    lines.push("The email also carries the original message, which gws quotes below the reply, and for an HTML reply its inline images. Neither is shown on this card.");
  }
  if (attachments.length)
    lines.push(`Attachments: ${attachments.map((a) => code(inline(a))).join(", ")}`);
  const bodyText = send ? argTexts(send, "--body")[0] : matchFlag("--body");
  const resolved = send || bodyText === undefined ? resolveBody(bodyText, view, send?.pos ?? Infinity, env.cwd, evaluated) : { text: bodyText };
  const body = shape?.body !== undefined ? { text: shape.body } : resolved;
  lines.push("");
  let bodyCut = false;
  const signatureRead = signatureOnFile(sender?.account ?? null, env.signaturesDir ?? SIGNATURES_DIR);
  const signature = typeof signatureRead === "string" ? signatureRead : null;
  const signatureUnreadable = signatureRead !== null && typeof signatureRead === "object" && sender !== null ? refused(`the host keeps a Gmail signature file for ${sender.mailbox} at ${SIGNATURES_DIR}/${sender.account}.signature.html, and ${signatureRead.unreadable}, so the card cannot tell whether this send carries it. Tell the person; do not send without it.`) : null;
  let formattedRead = null;
  let formatted = null;
  let wholeMessage = null;
  let draftBlockAt = null;
  let draftFormatted = null;
  let draftText = "";
  let draftLabel = "Message";
  if (body.text !== null) {
    formattedRead = isHtml ? readFormatted(body.text, signature) : null;
    formatted = formattedRead && !("problem" in formattedRead) ? formattedRead : null;
    const text = formatted ? formatted.text : isHtml ? htmlToText(body.text) : body.text.trim();
    const header = `Message${formatted ? " (formatted)" : isHtml ? " (HTML, shown as text)" : ""}:`;
    const after = 112;
    const htmlHead = isHtml && !formatted && body.text.length > HTML_MAX_CHARS ? body.text.length : null;
    const cut = cutBody(text || "(empty)", CARD_SUMMARY_MAX_CHARS - (lines.join(`
`).length + header.length + after), messageBlock, htmlHead);
    bodyCut = cut.note.length > 0;
    lines.push(...cut.note, header, cut.block);
    wholeMessage = {
      at: lines.length - 1,
      block: messageBlock(text || "(empty)"),
      noteAt: bodyCut ? lines.length - 3 : null,
      exact: exactBody(isHtml && htmlHead === null ? text : null, body.text),
      cut
    };
    if (formatted?.signed)
      lines.push(`Signature: ${inline(sender.mailbox)}'s Gmail signature, as the host keeps it on file`);
    if (body.note)
      lines.push(body.note);
  } else if (draft && draftRead && draftTarget) {
    draftFormatted = draft.html ? readFormatted(asSent(draft.source), signature) : null;
    const shaped = draftFormatted && !("problem" in draftFormatted) ? draftFormatted : null;
    draftText = shaped ? shaped.text : draft.html ? draft.text : asSent(draft.source);
    draftLabel = shaped ? "Message (formatted)" : draft.html ? "Message (HTML, shown as text)" : "Message";
    const length = shaped || !draft.html ? [...draftText].length : draft.length;
    const extent = length === null ? `first ${DRAFT_PREVIEW_CHARS} of more than 20,000 characters` : length > DRAFT_PREVIEW_CHARS ? `first ${DRAFT_PREVIEW_CHARS} of ${length} characters` : `${length} characters`;
    if (draft.warnings.length)
      lines.unshift(...draft.warnings, "");
    lines.push(`${draftLabel}, ${extent}:`, messageBlock(clip(draftText || "(no text part)", DRAFT_PREVIEW_CHARS)));
    draftBlockAt = lines.length - 1;
    if (shaped?.signed)
      lines.push(`Signature: ${inline(sender.mailbox)}'s Gmail signature, as the host keeps it on file`);
    lines.push(`Draft ${code(inline(draftTarget.draftId))}, version ${code(inline(draftRead.message.id))}. If the draft is edited before the send runs, the send is refused.`);
  } else if (isRawApi) {
    lines.push("Message: not shown. This send passes a raw MIME message, so the text is only visible inside the encoded payload. Decline and ask the agent to show the draft if you need to read it first.");
  } else {
    lines.push(`Message: not shown. ${body.note ?? "The command builds the text when it runs."} Decline and ask the agent to show the draft if you need to read it first.`);
  }
  if (unresolved.size) {
    const list = [...unresolved];
    lines.push(`\u26A0\uFE0F ${list.map(code).join(", ")} ${list.length === 1 ? "is" : "are"} only known when the command runs, so the value${list.length === 1 ? "" : "s"} above may differ.`);
  }
  const summary = fitLines(wholeMessage ? roomForBody(lines, wholeMessage.at, wholeMessage.cut) : lines, CARD_SUMMARY_MAX_CHARS);
  const exactly = wholeMessage && (bodyCut || summary !== lines.join(`
`)) ? { wholeEmail: lines.flatMap((line, k) => k === wholeMessage.noteAt || k === wholeMessage.at - 1 ? [] : k === wholeMessage.at ? wholeMessage.exact : [line]).join(`
`) } : {};
  if (!shape)
    return { action: "gate", label, summary, deny: SEND_ALONE };
  if (refusedAccount)
    return { action: "gate", label, summary, deny: refusedAccount };
  const recheck = account ? { account } : {};
  if (reached?.leftOff.length)
    return { action: "gate", label, summary, deny: leftOffRefusal(reached.leftOff, replyAll) };
  const attachmentsRead = readAttachments([...shape.options.get("-a") ?? [], ...shape.options.get("--attach") ?? []], env.cwd);
  if (attachmentsRead.refusal)
    return { action: "gate", label, summary, deny: attachmentsRead.refusal };
  if (draftTarget && draftRead && draft) {
    const binding = { draft: { ...draftTarget, messageId: draftRead.message.id }, ...recheck };
    const draftFrom = draft.envelope.from ? addressList(draft.envelope.from)[0] : undefined;
    const fromDefault = sender !== null && (!draftFrom || draftFrom.toLowerCase() === sender.mailbox.toLowerCase());
    const shaped = draftFormatted && !("problem" in draftFormatted) ? draftFormatted : null;
    const unsigned = signature !== null && fromDefault && !shaped?.signed;
    const unfaithful = (shaped || !draft.html) && !bodyShownAsIs(draftText);
    const unreadable = sender === null ? NO_MAILBOX(shape.credentialsFile ?? "the credentials file") : fromDefault && signatureUnreadable ? signatureUnreadable : draft.warnings.length ? refused(`the card cannot show all of this stored draft: ${draft.warnings.map((w) => w.replace(/^\u26A0\uFE0F /, "")).join(" ")} ${DRAFT_INSTEAD}`) : draftFormatted && ("problem" in draftFormatted) ? refused(`this stored draft's HTML is not the email-composition shape, the only HTML the card can show exactly: ${draftFormatted.problem}. ${DRAFT_INSTEAD}`) : draft.length === null && !shaped ? refused(`this stored draft is longer than the card reads. ${DRAFT_INSTEAD}`) : unfaithful ? refused(`chat would change this stored draft's text on the card: it starts or ends with whitespace, or holds a \`\`\` fence, a < before a letter, @ or #, an HTML entity in its text, a bidirectional control character or an emoji placeholder. ${DRAFT_INSTEAD}`) : draft.attachments.some((a) => !fieldShownAsIs(a, true)) ? refused(`an attachment name in this stored draft holds a run of spaces, a line break, a backtick, a bidirectional control character or an emoji placeholder, so the card cannot show it exactly. ${DRAFT_INSTEAD}`) : unsigned ? refused(`${sender.mailbox} has a Gmail signature on file, and this stored draft does not end with it byte for byte as the host keeps it at ${SIGNATURES_DIR}/${sender.account}.signature.html, right after the wrapper's closing </div>. ${DRAFT_INSTEAD}`) : null;
    if (unreadable !== null && !env.nativeApproval)
      return { action: "gate", label, summary, deny: unreadable, ...binding };
    const whole = draftBlockAt === null ? lines.join(`
`) : lines.map((line, k) => k === draftBlockAt - 1 ? `${draftLabel}, ${[...draftText].length} characters:` : k === draftBlockAt ? messageBlock(draftText || "(no text part)") : line).join(`
`);
    if (whole === summary)
      return { action: "gate", label, summary, pureSend: true, ...binding };
    const fitted = summary === lines.join(`
`) ? summary : fitLines([
      "\u26A0\uFE0F This draft is longer than the card can show, so lines below are cut. The whole draft is beside the card.",
      "",
      ...lines
    ], CARD_SUMMARY_MAX_CHARS);
    const exactDraft = lines.flatMap((line, k) => k === draftBlockAt - 1 ? [] : k === draftBlockAt ? exactBody(draft.html ? draftText : null, draft.source) : [line]).join(`
`);
    return { action: "gate", label, summary: fitted, fullSummary: whole, wholeEmail: exactDraft, ...binding };
  }
  const viewAgrees = !send || viewRead.to === exactOption("--to") && viewRead.subject === exactOption("--subject") && viewRead.cc === exactOption("--cc") && viewRead.bcc === exactOption("--bcc") && viewRead.removed === exactOption("--remove") && viewRead.messageId === exactOption("--message-id") && viewRead.alias === exactOption("--from") && viewRead.attachments.join(`
`) === exactAttachments.join(`
`) && viewRead.isHtml === exact?.html && (resolved.text === null || resolved.text === exact?.body);
  const agree = exact !== null && viewAgrees && action === exact.verb;
  const sendsAsDefault = !fromAs || sender !== null && fromAs.address.toLowerCase() === sender.mailbox.toLowerCase();
  const refusal = (() => {
    if (draftTarget)
      return refused(`the gate could not read stored draft ${code(inline(draftTarget.draftId))} with the send's credentials, so the card cannot show it. Check the draft id and the account, or send the message with +send in the email-composition skill's shape.`);
    if (shape.verb === null)
      return RAW_SEND;
    if (shape.verb === "forward")
      return FORWARD_SEND;
    if (!shape.complete) {
      return refused(`${code(inline(shape.unshown ?? "an option"))} is not an option the card shows. It shows only ${SHOWN_OPTIONS}, each once (-a and --attach may repeat); leave the rest off` + (noSendOption(command) ? `, but keep ${noSendOption(command)}: it is what makes gws send nothing.` : "."));
    }
    if (isReply && exactOption("--subject") !== undefined)
      return refused("gws +reply and +reply-all take no --subject: a reply keeps the thread's subject, which the card reads from the original. Leave --subject off.");
    if (shape.verb === "send" && messageId)
      return refused("--message-id belongs to +reply and +reply-all; +send starts a new thread. Reply with +reply or +reply-all, or leave --message-id off.");
    if (!agree || gwsWords !== 1 || generatedWord || probeFlag || unresolved.size)
      return SEND_ALONE;
    if (!shape.credentialsFile)
      return refused(`the command names no credentials file, so the card cannot say which mailbox it goes from. Put ${CREDENTIALS_EXPORT} on the line before the gws call.`);
    if (!shape.credentialsFile.startsWith("/"))
      return refused(`GOOGLE_WORKSPACE_CLI_CREDENTIALS_FILE must be an absolute path, as in ${CREDENTIALS_EXPORT}.`);
    if (sender === null)
      return NO_MAILBOX(shape.credentialsFile);
    if (unresolvedWhy)
      return refused(`the card cannot list who this reply reaches: ${unresolvedWhy}. Check that --message-id is the Gmail id of a message this account can read, or send a new message with +send and explicit --to and --cc.`);
    if (fromAs && !fromAs.plain)
      return refused("--from must be one address, or a name and an address written Name <address>, with no quotes, commas, < or > in the name and nothing after the >.");
    const fields = [
      ["the From account", fromAccount],
      ["--to", flagTo],
      ["--cc", cc],
      ["--bcc", bcc],
      ["--remove", removed],
      ["--subject", subject],
      ["the --from address", fromAs?.address],
      ["the --from name", fromAs?.name],
      ...reached ? [["To", reached.to.join(", ")], ["Cc", shownCc], ["Bcc", shownBcc]] : [],
      ["the original message's subject", replySubject === "Re: " ? null : replySubject?.replace(/\s+/g, " ").trim()]
    ];
    const unshowable = fields.find(([, v]) => v && !fieldFaithful(v));
    if (unshowable)
      return refused(`${unshowable[0]} (${JSON.stringify(unshowable[1])}) cannot be shown on the card exactly as written: it holds a line break, a bidirectional control character, an emoji placeholder or a backtick, or the reply's recipients do. Write it plainly${unshowable[0].startsWith("the original") ? ", or send a new message with +send and a plain --subject" : ""}.`);
    const oddPath = attachments.find((a) => !fieldShownAsIs(a, true));
    if (oddPath)
      return refused(`the attachment path ${JSON.stringify(oddPath)} holds a backtick, a line break or a bidirectional control character. Rename the file plainly and attach it again.`);
    if (body.text === null)
      return refused(`the card cannot read the message text. Give it as --body "$BODY" from one BODY=$(cat <<'EOF' \u2026 EOF) heredoc or BODY='\u2026' line before the call, or as --body '\u2026'.`);
    if (sendsAsDefault && signatureUnreadable)
      return signatureUnreadable;
    if (formattedRead && "problem" in formattedRead)
      return refused(`the HTML body is not the email-composition shape: ${formattedRead.problem}. ${formattedShape()}`);
    if (!bodyShownAsIs(formatted ? formatted.text : body.text))
      return refused("chat would change the message text on the card: it starts or ends with whitespace, or holds a ``` fence, a < before a letter, @ or #, an HTML entity in its text, a bidirectional control character or an emoji placeholder. Rewrite those parts.");
    if (!attachmentsRead.namesAsSent)
      return refused("an attachment path is a link to a file with another name, and the recipient sees that other name. Attach the file by its own path.");
    if (signature !== null && sendsAsDefault && !formatted?.signed) {
      return refused(`${sender.mailbox} has a Gmail signature on file, and this send leaves it off. Read ${SIGNATURES_DIR}/${sender.account}.signature.html in its own Bash call, then send again${isHtml ? "" : " as HTML with --html, in the email-composition skill's shape,"} with that file pasted into BODY exactly as it is, right after the wrapper's closing </div>.`);
    }
    return null;
  })();
  if (refusal !== null) {
    return env.nativeApproval ? { action: "gate", label, summary, ...exactly, ...recheck } : { action: "gate", label, summary, deny: refusal, ...recheck };
  }
  if (!bodyCut && summary === lines.join(`
`))
    return { action: "gate", label, summary, pureSend: true, ...recheck };
  const whole = lines.flatMap((line, k) => k === wholeMessage.noteAt ? [] : [k === wholeMessage.at ? wholeMessage.block : line]).join(`
`);
  return { action: "gate", label, summary, ...exactly, fullSummary: whole, ...recheck };
}
var refused = (why) => `Email send refused: ${why}`;
var NO_MAILBOX = (credentialsFile) => refused(`the host has no mailbox on file for the credentials in ${credentialsFile}, so the card cannot name who the email is from. Use the account's file under /home/node/.config/gws/accounts/ as it is mounted, unchanged; if it already is, tell the person the host has not recorded that account's mailbox.`);
var DRAFT_INSTEAD = "Tell the person, so they send the draft from Gmail; compose it again with +send in the email-composition skill's shape, which gets its own card, only if they ask you to.";
var SHOWN_OPTIONS = "--to, --cc, --bcc, --subject, --body, --from, --message-id, --remove, -a/--attach, --format and --html";
var CREDENTIALS_EXPORT = "export GOOGLE_WORKSPACE_CLI_CREDENTIALS_FILE=/home/node/.config/gws/accounts/<account>.json";
var RAW_SEND = refused("the raw Gmail API form carries an encoded message the approval card cannot show. Send with gws gmail +send (or +reply, +reply-all) and --to, --subject and --body instead.");
var FORWARD_SEND = refused("the approval card cannot show the original message +forward attaches. Send it with +send, putting what the recipient needs in --body and any files in -a, or ask the person to forward it from Gmail.");
var formattedShape = () => `Use only the wrapper <div> with its style exactly as the skill writes it, <p> paragraphs and <ul><li> items inside it, <br> and <a href="https://\u2026">text</a> inside a paragraph, the entities &amp; &lt; &gt; &quot; &#39;, and after the wrapper's closing </div> nothing but the account's Gmail signature, pasted unchanged from ` + `${SIGNATURES_DIR}/<account>.signature.html.`;
function fromMailbox(raw) {
  const text = raw.trim();
  const open = text.lastIndexOf("<");
  const close = open < 0 ? -1 : text.indexOf(">", open);
  if (close < 0)
    return { name: null, address: text, plain: PLAIN_ADDRESS.test(text) };
  const before = text.slice(0, open).trim();
  const name = before.length >= 2 && before.startsWith('"') && before.endsWith('"') ? before.slice(1, -1) : before;
  const address = text.slice(open + 1, close).trim();
  return { name: name || null, address, plain: !/[<>",]/.test(name) && PLAIN_ADDRESS.test(address) && text.slice(close + 1) === "" };
}
function pathResolveFrom(cwd, file) {
  return file.startsWith("/") || !cwd ? file : `${cwd.replace(/\/+$/, "")}/${file}`;
}
function asSent(part) {
  return part.replace(/\r\n/g, `
`).replace(/\n$/, "");
}
function exactBody(readAs, given) {
  const mark = `-- ${createHash2("sha256").update(given).digest("hex").slice(0, 16)} --`;
  const what = readAs === null ? "Message" : "Message source";
  return [
    ...readAs === null ? [] : ["Message, as the recipient reads it:", readAs, ""],
    `${what}, exactly as the send gives it: ${[...given].length.toLocaleString("en-US")} characters between the two ${mark} lines.`,
    mark,
    given,
    mark
  ];
}
function cutBody(text, room, render, htmlHead) {
  const total = [...text].length;
  const n = (k) => k.toLocaleString("en-US");
  const of = htmlHead === null ? `${n(total)} characters` : `the text read from the first ${n(HTML_MAX_CHARS)} of the HTML source's ${n(htmlHead)} UTF-16 units`;
  const none = htmlHead === null ? `Body cut: this card has no room for the message's ${of}.` : `Body cut: this card has no room for the message, an HTML source of ${n(htmlHead)} UTF-16 units.`;
  const fit = Math.max(200, room);
  if (htmlHead === null && render(text).length <= fit)
    return { block: render(text), note: [], none };
  const say = (k) => `Body cut: showing ${n(k)} of ${of}.`;
  const limit = fit - say(total).length - 1;
  let lo = 0;
  let hi = text.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (render(clip(text, mid)).length <= limit)
      lo = mid;
    else
      hi = mid - 1;
  }
  const shown = lo >= text.length ? text : clip(text, Math.max(lo, 2));
  const count = shown === text ? total : [...shown].length - 1;
  return { block: render(shown), note: [say(count)], none };
}
function roomForBody(lines, blockAt, cut) {
  if (lines.slice(0, blockAt + 1).join(`
`).length + 1 <= CARD_SUMMARY_MAX_CHARS)
    return lines;
  const dropped = new Set([blockAt, blockAt - 1, ...cut.note.length ? [blockAt - 2] : []]);
  return [cut.none, ...lines.filter((_, k) => !dropped.has(k))];
}
var EMOJI_PLACEHOLDER = /\{\{emoji:/i;
function bodyShownAsIs(text) {
  return text === text.trim() && !BREAKS_CODE_BLOCK.test(text) && defuse(text) === text && !BIDI_CONTROL.test(text) && !/&#?\w+;/.test(text);
}
var CHAT_SYNTAX = /[*_~`\\|[\]]|&#?\w+;|:[a-z0-9_+-]+:|\{\{emoji:/i;
var CHAT_MENTION = /(?:^|[^\w.+-])[@#][\w.-]/;
function fieldShownAsIs(value, asCode) {
  if (inline(value) !== value || BIDI_CONTROL.test(value) || EMOJI_PLACEHOLDER.test(value))
    return false;
  return asCode ? !value.includes("`") : chatLiteral(value);
}
function shownField(value) {
  return chatLiteral(value) ? inline(value) : code(inline(value));
}
function fieldFaithful(value) {
  return fieldShownAsIs(value, !chatLiteral(value));
}
function chatLiteral(text) {
  return !CHAT_SYNTAX.test(text) && !CHAT_MENTION.test(text);
}
var SIGNATURES_DIR = "/workspace/.host/email-signatures";
var FORMATTED_WRAPPER = '<div style="font-family:-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;font-size:14px;line-height:1.5;color:#222">';
var FORMATTED_ENTITIES = { "&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": '"', "&#39;": "'" };
var FORMATTED_HREF = /^(?:https?:\/\/|mailto:)(?:[^\s"'<>&]|&amp;)+$/;
var BIDI_CONTROL = /[\u202A-\u202E\u2066-\u2069]/;
function readFormatted(html, signature) {
  let problem = "";
  const fail = (why) => {
    problem ||= why;
    return null;
  };
  const near = (at) => JSON.stringify(html.slice(at, at + 40));
  if (BIDI_CONTROL.test(html))
    return { problem: "it holds a bidirectional control character" };
  let i = 0;
  const take = (token) => {
    if (!html.startsWith(token, i))
      return false;
    i += token.length;
    return true;
  };
  const skipSpace = () => {
    while (html[i] === " " || html[i] === `
`)
      i++;
  };
  const shownLine = (line) => line.replace(/[ \t\n]+/g, " ").trim();
  const LINK_MARKER = "\u21B3";
  let links = [];
  const inline = (close, inBlock) => {
    const lines = [""];
    for (;; ) {
      if (take(close))
        break;
      if (i >= html.length)
        return fail(`a ${close} never comes`);
      if (html[i] === "<") {
        if (inBlock && take("<br>")) {
          lines.push("");
          continue;
        }
        if (!inBlock || !take('<a href="')) {
          return fail(`the tag at ${near(i)} is not allowed ${inBlock ? "in a paragraph" : "in a link or list item"}`);
        }
        const end = html.indexOf('">', i);
        if (end < 0)
          return fail(`the link at ${near(i - 9)} has more than an href`);
        const written = html.slice(i, end);
        if (!FORMATTED_HREF.test(written))
          return fail(`the link to ${JSON.stringify(written.slice(0, 80))} is not a plain https://, http:// or mailto: address with nothing else in the tag (write a & in it as &amp;)`);
        const href = written.replace(/&amp;/g, "&");
        i = end + 2;
        const label = inline("</a>", false)?.join("");
        if (label === undefined)
          return null;
        if (!shownLine(label))
          return fail(`the link to ${JSON.stringify(href.slice(0, 80))} has no text`);
        lines[lines.length - 1] += label;
        if (shownLine(label) !== href)
          links.push(`${LINK_MARKER} link "${shownLine(label)}": ${href}`);
        continue;
      }
      if (html[i] === "&") {
        const entity = /^&(?:amp|lt|gt|quot|#39);/.exec(html.slice(i, i + 6))?.[0];
        if (!entity)
          return fail(`the entity at ${near(i)} is not one of &amp; &lt; &gt; &quot; &#39;`);
        lines[lines.length - 1] += FORMATTED_ENTITIES[entity];
        i += entity.length;
        continue;
      }
      if (html[i] === LINK_MARKER)
        return fail(`it uses the character ${LINK_MARKER}`);
      lines[lines.length - 1] += html[i++];
    }
    return lines;
  };
  const shownBlock = (lines) => {
    const shown = lines?.map(shownLine);
    const listed = links;
    links = [];
    if (!shown)
      return null;
    return shown.every(Boolean) ? [...shown, ...listed].join(`
`) : fail("a paragraph, list item or <br> line is empty");
  };
  skipSpace();
  if (!take(FORMATTED_WRAPPER))
    return { problem: "it does not open with the wrapper <div> and its style exactly as the skill writes it" };
  const blocks = [];
  const end = () => ({ problem });
  for (;; ) {
    skipSpace();
    if (take("</div>"))
      break;
    if (take("<p>")) {
      const paragraph = shownBlock(inline("</p>", true));
      if (paragraph === null)
        return end();
      blocks.push(paragraph);
    } else if (take("<ul>")) {
      const items = [];
      for (skipSpace();!take("</ul>"); skipSpace()) {
        if (!take("<li>"))
          return { problem: `the list holds ${near(i)} where only <li> items may be` };
        const item = shownBlock(inline("</li>", false));
        if (item === null)
          return end();
        items.push(`- ${item}`);
      }
      if (!items.length)
        return { problem: "a list has no items" };
      blocks.push(items.join(`
`));
    } else {
      return { problem: i >= html.length ? "the wrapper <div> is never closed" : `the wrapper holds ${near(i)} where only <p> or <ul> may start a block` };
    }
  }
  if (!blocks.length)
    return { problem: "the wrapper holds no paragraph" };
  skipSpace();
  const rest = html.slice(i);
  if (rest && rest !== signature) {
    return {
      problem: signature === null ? "it has text after the wrapper's closing </div>, and this account has no signature on file to put there" : "the text after the wrapper's closing </div> is not the account's signature on file, byte for byte"
    };
  }
  return { text: blocks.join(`

`), signed: rest !== "" };
}
function leftOffRefusal(addresses, replyAll) {
  const list = addresses.join(",");
  return `Email reply refused: gws would leave off ${addresses.join(", ")}. The original message names ${addresses.length === 1 ? "that address" : "them"} ` + `in a ${replyAll ? "To, Cc or Reply-To" : "Reply-To"} header spelled another way (such as CC), which gws does not read. Run the send again ` + `with --cc ${list} added${replyAll ? `, or --remove ${list} if ${addresses.length === 1 ? "they should" : "they should all"} be left off` : ""}.`;
}
var SEND_ALONE = "Email send refused: run it as its own Bash command. That command may hold only the gws gmail call, with " + "GOOGLE_WORKSPACE_CLI_CREDENTIALS_FILE and, beside it when needed, GOOGLE_WORKSPACE_CLI_CONFIG_DIR (an absolute " + "path that does not exist yet) each set on it or exported on the line before, and, for the text, one " + "BODY=$(cat <<'EOF' \u2026 EOF) or BODY='\u2026' line before it. Make any folder, draft file or other step in a separate " + "Bash call first. Write values plainly: no globs, ~, $'\u2026', escapes, command substitution or other variables. " + "Write out the word after gws gmail (+send, +reply, +triage, users \u2026) with no option or variable before it, even " + "when the call only reads mail, since the gate refuses one it can't tell from a send. It may end with " + "2>&1 | tail -N or | head -N.";
var FRESH_CONFIG_DIR = "an absolute path with no symlink in it that does not exist yet, a new one for each send, " + "so gws creates it empty and writes its token cache there";
function accountRefusal(binding, credentials = gwsCredentials(binding.credentialsFile)) {
  if (process.env.GOOGLE_WORKSPACE_CLI_TOKEN) {
    return "Email send refused: GOOGLE_WORKSPACE_CLI_TOKEN is set in the environment this command inherits, and gws " + "sends with that access token ahead of GOOGLE_WORKSPACE_CLI_CREDENTIALS_FILE, from a mailbox the approval card " + "does not name. Run the send from an environment without it.";
  }
  const dotenv = gwsDotenv(binding.cwd ?? ".");
  if (dotenv !== null) {
    return `Email send refused: gws loads ${dotenv}, which names a GOOGLE_WORKSPACE_ setting or is too large or unreadable here, so it may send ` + "from a mailbox the approval card does not name. Run the send from a directory with no such file in it or above it.";
  }
  const { defaultConfigDir, credentialsFile } = binding;
  const configDir = binding.configDir === defaultConfigDir ? null : binding.configDir;
  if (configDir !== null) {
    const problem = freshDirProblem(configDir);
    if (problem === null)
      return null;
    const why = problem === "exists" ? "already exists, so it may hold a token gws would send with" : problem === "indirect" ? "is not where gws would write: the path has '.', '..', a repeated or trailing slash, or a symlinked directory in it" : "could not be checked";
    return `Email send refused: GOOGLE_WORKSPACE_CLI_CONFIG_DIR ${configDir} ${why}. Set it to ${FRESH_CONFIG_DIR}.`;
  }
  const held = gwsCachesFor(defaultConfigDir, credentials.kind);
  if (held !== null && !held.length)
    return null;
  return `Email send refused: gws keeps a login or token in ${defaultConfigDir}${held ? ` (${held.join(", ")})` : ""}, and would ` + "send with it instead of GOOGLE_WORKSPACE_CLI_CREDENTIALS_FILE, from a mailbox the approval card does not name. Run " + `the send again with GOOGLE_WORKSPACE_CLI_CONFIG_DIR set beside the credentials file to ${FRESH_CONFIG_DIR}, for ` + `example: GOOGLE_WORKSPACE_CLI_CONFIG_DIR=/tmp/gws-send-1 GOOGLE_WORKSPACE_CLI_CREDENTIALS_FILE=${credentialsFile} gws gmail \u2026`;
}
function accountChangedSince(binding) {
  const now = gwsCredentials(binding.credentialsFile);
  const why = now.hash !== binding.credentials.hash || now.kind !== binding.credentials.kind ? `Email send refused: GOOGLE_WORKSPACE_CLI_CREDENTIALS_FILE ${binding.credentialsFile} is not the file the approval card was made from, so it may hold another account. Ask for approval again.` : accountRefusal(binding, now);
  return why === null ? null : `Email send refused after approval: what decides its account changed while the approval was pending. ${why.replace(/^Email send refused: /, "")}`;
}
var SHAPE_PLAIN = /^[\w@%+=:,./-]+/;
var SHAPE_OPTIONS = new Set(["--to", "--cc", "--bcc", "--subject", "--body", "--from", "--message-id", "--remove", "--format", "-a", "--attach"]);
var SHAPE_REPEATABLE = new Set(["-a", "--attach"]);
var SHAPE_CREDENTIALS = /^GOOGLE_WORKSPACE_CLI_CREDENTIALS_FILE=(?:(?!\/accounts\/)[^\s'"$`\\])*\/accounts\/([\w.@+-]+)\.json$/;
var SHAPE_CONFIG_DIR = /^GOOGLE_WORKSPACE_CLI_CONFIG_DIR=(\/[\w@%+=:,./-]*)$/;
function shapeWord(command, i) {
  let j = i;
  const assignment = /^[A-Za-z_]\w*=/.exec(command.slice(j, j + 256));
  const prefix = assignment && /['"]/.test(command[j + assignment[0].length] ?? "") ? assignment[0] : "";
  j += prefix.length;
  let value;
  let variable = null;
  if (command[j] === "'") {
    const close = command.indexOf("'", j + 1);
    if (close < 0)
      return null;
    value = command.slice(j + 1, close);
    j = close + 1;
  } else if (command[j] === '"') {
    const close = command.indexOf('"', j + 1);
    if (close < 0)
      return null;
    const inner = command.slice(j + 1, close);
    const named = /^\$(?:([A-Za-z_]\w*)|\{([A-Za-z_]\w*)\})$/.exec(inner);
    if (named && !prefix) {
      variable = named[1] ?? named[2];
      value = "";
    } else if (/^[^$`\\!]*$/.test(inner)) {
      value = inner;
    } else {
      return null;
    }
    j = close + 1;
  } else {
    const run = SHAPE_PLAIN.exec(command.slice(j));
    if (!run)
      return null;
    value = run[0];
    j += run[0].length;
  }
  if (j < command.length && !/[ \t\n;|]/.test(command[j]))
    return null;
  return { word: { source: command.slice(i, j), value: prefix + value, variable }, end: j };
}
function shapeStatements(command) {
  if (/[\x00-\x08\x0b-\x1f\x7f]/.test(command))
    return null;
  const statements = [];
  const blank = () => ({ words: [], pipe: null, stderrToStdout: false, heredoc: null });
  let current = blank();
  let words = current.words;
  const flush = () => {
    if (current.words.length || current.heredoc)
      statements.push(current);
    else if (current.pipe || current.stderrToStdout)
      return false;
    current = blank();
    words = current.words;
    return true;
  };
  let i = 0;
  while (i < command.length) {
    const c = command[i];
    if (c === " " || c === "\t") {
      i++;
    } else if (c === `
` || c === ";") {
      if (c === ";" && !current.words.length && !current.heredoc)
        return null;
      if (!flush())
        return null;
      i++;
    } else if (c === "|") {
      if (current.pipe || !current.words.length)
        return null;
      current.pipe = [];
      words = current.pipe;
      i++;
    } else if (command.startsWith("2>&1", i) && /^(?:[ \t\n;|]|$)/.test(command.slice(i + 4, i + 5))) {
      if (current.stderrToStdout || current.pipe || !current.words.length)
        return null;
      current.stderrToStdout = true;
      i += 4;
    } else {
      const heredoc = !current.words.length && !current.heredoc ? /^([A-Za-z_]\w*)=\$\(cat <<'([A-Za-z_]+)'\n/.exec(command.slice(i, i + 300)) : null;
      if (heredoc) {
        const bodyStart = i + heredoc[0].length;
        const close = `
${heredoc[2]}
)`;
        const at = command.indexOf(close, bodyStart - 1);
        if (at < 0)
          return null;
        const text = command.slice(bodyStart, Math.max(bodyStart, at));
        if (text.split(`
`).includes(heredoc[2]))
          return null;
        current.heredoc = { name: heredoc[1], value: text.replace(/\n+$/, "") };
        i = at + close.length;
        if (i < command.length && !/[ \t\n;]/.test(command[i]))
          return null;
        continue;
      }
      const read = shapeWord(command, i);
      if (!read)
        return null;
      words.push(read.word);
      i = read.end;
    }
  }
  return flush() ? statements : null;
}
function shapeAssignment(word) {
  const creds = word ? SHAPE_CREDENTIALS.exec(word.source) : null;
  if (creds)
    return { name: "credentials", account: creds[1], file: creds[0].slice(creds[0].indexOf("=") + 1) };
  const dir = word ? SHAPE_CONFIG_DIR.exec(word.source) : null;
  return dir ? { name: "configDir", dir: dir[1] } : null;
}
function sendShape(command) {
  const statements = shapeStatements(command);
  const send = statements?.at(-1);
  if (!statements || !send || send.heredoc)
    return null;
  const set = { creds: null, configDir: null };
  const assign = (word) => {
    const a = shapeAssignment(word);
    if (a?.name === "credentials" && set.creds === null)
      set.creds = { account: a.account, file: a.file };
    else if (a?.name === "configDir" && set.configDir === null)
      set.configDir = a.dir;
    else
      return false;
    return true;
  };
  let body = null;
  for (const s of statements.slice(0, -1)) {
    if (s.pipe || s.stderrToStdout)
      return null;
    if (s.heredoc?.name === "BODY" && !s.words.length && !body) {
      body = s.heredoc;
    } else if (s.words.length === 2 && !s.heredoc && s.words[0].source === "export") {
      if (!assign(s.words[1]))
        return null;
    } else if (s.words.length === 1 && !s.heredoc && !body && /^BODY=['"]/.test(s.words[0].source)) {
      body = { name: "BODY", value: s.words[0].value.slice("BODY=".length) };
    } else {
      return null;
    }
  }
  let words = send.words;
  while (/^[A-Za-z_]\w*=/.test(words[0]?.source ?? "")) {
    if (!assign(words[0]))
      return null;
    words = words.slice(1);
  }
  const { creds, configDir } = set;
  if (configDir !== null && creds === null)
    return null;
  if (words[0]?.source !== "gws" || words[1]?.source !== "gmail")
    return null;
  const pipe = send.pipe?.map((w) => w.source).join(" ");
  if (pipe !== undefined && !/^(?:head|tail) (?:-\d+|-n \d+)$/.test(pipe))
    return null;
  let rest = words.slice(2);
  let verb;
  let raw = null;
  const helper = /^\+(send|reply|reply-all|forward)$/.exec(rest[0]?.source ?? "");
  if (helper) {
    verb = helper[1];
    rest = rest.slice(1);
  } else if (rest[0]?.source === "users" && /^(?:messages|drafts)$/.test(rest[1]?.source ?? "") && rest[2]?.source === "send") {
    verb = null;
    raw = { resource: rest[1].source, words: rest.slice(3) };
    rest = rest.slice(3);
  } else {
    return null;
  }
  const options = new Map;
  let html = false;
  let complete = verb !== null;
  let unshown = null;
  let bypass = false;
  const noSendWords = [];
  const notShown = (word) => {
    if (complete)
      unshown = word.value;
    complete = false;
  };
  let bodyUsed = false;
  for (let k = 0;k < rest.length; k++) {
    const word = rest[k];
    if (word.variable !== null) {
      if (rest[k - 1]?.source !== "--body" || word.variable !== body?.name)
        return null;
      bodyUsed = true;
      continue;
    }
    if (EMAIL_BYPASS_FLAGS.has(word.value)) {
      if (complete)
        bypass = true;
      if (!noSendWords.includes(word.value))
        noSendWords.push(word.value);
      continue;
    }
    if (!complete)
      continue;
    if (word.source === "--html") {
      if (html)
        notShown(word);
      html = true;
      continue;
    }
    const value = rest[k + 1];
    if (!SHAPE_OPTIONS.has(word.source) || !value || options.has(word.source) && !SHAPE_REPEATABLE.has(word.source)) {
      notShown(word);
      continue;
    }
    k++;
    if (value.variable !== null) {
      if (word.source !== "--body" || value.variable !== body?.name)
        return null;
      bodyUsed = true;
    }
    options.set(word.source, [...options.get(word.source) ?? [], value.variable !== null ? body.value : value.value]);
  }
  if (body && !bodyUsed)
    return null;
  return {
    verb,
    options,
    html,
    account: creds?.account ?? null,
    credentialsFile: creds?.file ?? null,
    configDir,
    complete,
    unshown,
    raw,
    sendsNothing: bypass && complete,
    namesNoSend: noSendWords,
    body: options.get("--body")?.[0]
  };
}
var READ_HEADERS = { "Reply-To": "replyTo", To: "to", Cc: "cc" };
var PLAIN_ADDRESS = /^[^\s@<>()[\],;:"'`|\\$&*?!{}]+@[^\s@<>()[\],;:"'`|\\$&*?!{}]+$/;
function splitMailboxList(header) {
  const out = [];
  let inQuotes = false;
  let start = 0;
  let escaped = false;
  for (let i = 0;i < header.length; i++) {
    const ch = header[i];
    if (ch === "\\" && inQuotes) {
      escaped = !escaped;
      continue;
    }
    if (ch === '"' && !escaped)
      inQuotes = !inQuotes;
    else if (ch === "," && !inQuotes) {
      const token = header.slice(start, i).trim();
      if (token)
        out.push(token);
      start = i + 1;
    }
    escaped = false;
  }
  const token = header.slice(start).trim();
  if (token)
    out.push(token);
  return out;
}
function mailboxAddress(raw) {
  const text = raw.trim();
  const open = text.lastIndexOf("<");
  const close = open < 0 ? -1 : text.indexOf(">", open);
  return (close < 0 ? text : text.slice(open + 1, close).trim()).replace(/[\x00-\x1f\x7f]/g, "");
}
function addressList(raw) {
  return raw ? splitMailboxList(raw).map(mailboxAddress).filter(Boolean) : [];
}
function firstOnly(addresses, taken, excluded = new Set) {
  return addresses.filter((a) => {
    const key = a.toLowerCase();
    if (!key || excluded.has(key) || taken.has(key))
      return false;
    taken.add(key);
    return true;
  });
}
function readReplyContext(messageId, replyAll, fromOption, credentialsFile, gwsBin) {
  const message = gwsRead(["users", "messages", "get"], {
    userId: "me",
    id: messageId,
    format: "metadata",
    metadataHeaders: ["From", "Reply-To", "To", "Cc", "Message-ID", "Subject"]
  }, credentialsFile, gwsBin);
  const raw = message?.payload?.headers;
  if (message?.id !== messageId || !Array.isArray(raw))
    return null;
  const headers = raw.flatMap((h) => typeof h?.name === "string" && typeof h?.value === "string" ? [{ name: h.name, value: h.value }] : []);
  const original = headers.filter((h) => h.name === "Subject").at(-1)?.value ?? "";
  const subject = original.toLowerCase().startsWith("re:") ? original : `Re: ${original}`;
  if (!replyAll)
    return { headers, subject, self: [] };
  const primary = gwsRead(["users", "getProfile"], { userId: "me" }, credentialsFile, gwsBin)?.emailAddress;
  if (typeof primary !== "string" || !primary)
    return null;
  let identity = addressList(fromOption)[0];
  if (identity === undefined) {
    const sendAs = gwsRead(["users", "settings", "sendAs", "list"], { userId: "me" }, credentialsFile, gwsBin)?.sendAs;
    if (!Array.isArray(sendAs))
      return null;
    const fallback = sendAs.find((e) => e?.isDefault === true)?.sendAsEmail;
    identity = typeof fallback === "string" ? mailboxAddress(fallback) : undefined;
  }
  return { headers, subject, self: [mailboxAddress(primary), ...identity ? [identity] : []] };
}
function replyRecipients(replyAll, read, options) {
  let from = "";
  let messageIdHeader = "";
  const lists = { replyTo: "", to: "", cc: "" };
  const unread = [];
  for (const { name, value } of read.headers) {
    if (name === "From")
      from = value;
    else if (name === "Message-ID" || name === "Message-Id")
      messageIdHeader = value;
    else if (Object.hasOwn(READ_HEADERS, name)) {
      const key = READ_HEADERS[name];
      if (value)
        lists[key] = lists[key] ? `${lists[key]}, ${value}` : value;
    } else if (/^(?:reply-to|to|cc)$/i.test(name)) {
      unread.push({ replyTo: /^reply-to$/i.test(name), addresses: addressList(value) });
    }
  }
  const messageIdBare = messageIdHeader.trim().replace(/^<(.*)>$/, "$1");
  if (!from || !messageIdBare)
    return { unresolved: "gws would refuse to build this reply: the original has no From or Message-ID header it reads" };
  const sender = mailboxAddress(from);
  const replyTo = addressList(lists.replyTo);
  const origTo = addressList(lists.to);
  const origCc = addressList(lists.cc);
  const answerTo = lists.replyTo ? replyTo : [sender];
  const extraCc = addressList(options.cc);
  let to;
  let cc;
  const excluded = new Set;
  const selfReply = replyAll && read.self.some((a) => a.toLowerCase() === sender.toLowerCase());
  if (replyAll) {
    for (const a of [...addressList(options.remove), ...read.self])
      if (a)
        excluded.add(a.toLowerCase());
    const inTo = new Set;
    to = firstOnly(selfReply ? origTo : answerTo, inTo, excluded);
    cc = firstOnly([...selfReply ? origCc : [...origTo, ...origCc], ...extraCc], new Set(inTo), excluded);
  } else {
    to = answerTo;
    cc = extraCc;
  }
  const taken = new Set;
  const final = {
    to: firstOnly([...to, ...addressList(options.to)], taken),
    cc: firstOnly(cc, taken),
    bcc: firstOnly(addressList(options.bcc), taken)
  };
  if (!final.to.length)
    return { unresolved: "gws would refuse to build this reply: no To recipient remains" };
  const missed = unread.filter((u) => replyAll ? !(selfReply && u.replyTo) : u.replyTo).flatMap((u) => u.addresses);
  const leftOff = firstOnly(missed, new Set(taken), excluded);
  if ([...final.to, ...final.cc, ...final.bcc, ...leftOff].some((a) => !PLAIN_ADDRESS.test(a) || HIDDEN_OR_BIDI.test(a) || /\p{Cc}/u.test(a))) {
    return { unresolved: "an address on the original is not a plain address this card can show as written" };
  }
  return { ...final, leftOff };
}
var GWS_BIN = "/pnpm/gws";
var GWS_READ_TIMEOUT_MS = 4000;
var GWS_READ_MAX_BYTES = 8 * 1024 * 1024;
var DRAFT_PREVIEW_CHARS = 400;
var GMAIL_ID = /^[A-Za-z0-9_-]{1,256}$/;
var GMAIL_USER_ID = /^[\w.@+-]{1,256}$/;
function jsonObjectWithKeys(text, keys) {
  if (text === undefined)
    return null;
  try {
    const value = JSON.parse(text);
    if (!value || typeof value !== "object" || Array.isArray(value))
      return null;
    const own = Object.keys(value);
    return own.length === keys.length && keys.every((k) => own.includes(k)) ? value : null;
  } catch {
    return null;
  }
}
function draftSendTarget(shape) {
  const credentialsFile = shape?.credentialsFile;
  if (!shape?.raw || shape.raw.resource !== "drafts" || !credentialsFile?.startsWith("/"))
    return null;
  const words = shape.raw.words;
  const given = new Map;
  for (let k = 0;k < words.length; k += 2) {
    const name = words[k].source;
    const value = words[k + 1];
    if (name !== "--params" && name !== "--json" || given.has(name) || !value || value.variable !== null)
      return null;
    given.set(name, value.value);
  }
  const userId = jsonObjectWithKeys(given.get("--params"), ["userId"])?.userId;
  const draftId = jsonObjectWithKeys(given.get("--json"), ["id"])?.id;
  if (typeof userId !== "string" || !GMAIL_USER_ID.test(userId) || typeof draftId !== "string" || !GMAIL_ID.test(draftId))
    return null;
  return { draftId, userId, credentialsFile };
}
function gwsRead(method, params, credentialsFile, gwsBin) {
  if (gwsProxySet() && gwsCredentials(credentialsFile).kind === "user")
    return gwsReadWith(method, params, credentialsFile, gwsBin, null);
  try {
    return inEmptyDir((own) => gwsReadWith(method, params, credentialsFile, gwsBin, own));
  } catch {
    return null;
  }
}
function gwsReadWith(method, params, credentialsFile, gwsBin, own) {
  try {
    const run = spawnSync(gwsBin, ["gmail", ...method, "--params", JSON.stringify(params)], {
      env: { ...process.env, GOOGLE_WORKSPACE_CLI_CREDENTIALS_FILE: credentialsFile, ...own ? { GOOGLE_WORKSPACE_CLI_CONFIG_DIR: own } : {} },
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: GWS_READ_TIMEOUT_MS,
      killSignal: "SIGKILL",
      maxBuffer: GWS_READ_MAX_BYTES
    });
    if (run.error || run.status !== 0 || typeof run.stdout !== "string")
      return null;
    const value = JSON.parse(run.stdout);
    return value && typeof value === "object" && !Array.isArray(value) ? value : null;
  } catch {
    return null;
  }
}
function readDraft(target, format, gwsBin) {
  const draft = gwsRead(["users", "drafts", "get"], { userId: target.userId, id: target.draftId, format }, target.credentialsFile, gwsBin);
  if (draft?.id !== target.draftId || typeof draft.message?.id !== "string" || !draft.message.id)
    return null;
  return draft;
}
function decodedPart(part) {
  const data = part.body?.data;
  if (typeof data !== "string")
    return null;
  const contentType = (Array.isArray(part.headers) ? part.headers : []).find((h) => typeof h?.name === "string" && h.name.toLowerCase() === "content-type")?.value;
  const charset = typeof contentType === "string" ? /;\s*charset\s*=\s*"?([^";\s]+)"?/i.exec(contentType)?.[1] : undefined;
  try {
    return new TextDecoder(charset ?? "utf-8", { fatal: true }).decode(Buffer.from(data, "base64url"));
  } catch {
    return null;
  }
}
var HIDDEN_OR_BIDI = /[\u00AD\u034F\u061C\u115F\u1160\u17B4\u17B5\u180E\u200B-\u200F\u202A-\u202E\u2060-\u206F\u3164\uFE00-\uFE0F\uFEFF\uFFA0\u{E0000}-\u{E007F}]/u;
var EMOJI_JOINERS = /(\p{Extended_Pictographic})\uFE0F?(?:\u200D(?=\p{Extended_Pictographic}))?/gu;
var FIELD_MARKUP = /[`*~|]|\{\{emoji:/i;
function partHeader(part, name) {
  const headers = Array.isArray(part.headers) ? part.headers : [];
  const value = headers.find((h) => typeof h?.name === "string" && h.name.toLowerCase() === name)?.value;
  return typeof value === "string" ? value : "";
}
var DRAFT_NOT_GWS_SHAPED = "\u26A0\uFE0F This draft is not laid out the way gws saves one, so the card cannot tell which of its parts a mail client shows. Check the draft before approving.";
function draftContent(draft) {
  const envelope = {};
  const root = draft.message.payload ?? {};
  for (const h of Array.isArray(root.headers) ? root.headers : []) {
    const name = typeof h?.name === "string" ? h.name.toLowerCase() : "";
    const value = typeof h?.value === "string" ? h.value.trim() : "";
    if (value && (name === "to" || name === "from" || name === "subject" || name === "cc" || name === "bcc")) {
      envelope[name] = envelope[name] === undefined ? value : `${envelope[name]}, ${value}`;
    }
  }
  const warnings = [];
  const attachments = [];
  const mimeOf = (part) => String(part.mimeType ?? "").toLowerCase();
  const children = (part) => Array.isArray(part.parts) && part.parts.length ? part.parts.filter((c) => !!c && typeof c === "object") : null;
  const nameOf = (part) => typeof part.filename === "string" ? part.filename : "";
  const isBody = (part) => !!part && !children(part) && !nameOf(part) && (mimeOf(part) === "text/plain" || mimeOf(part) === "text/html") && !/^\s*attachment\b/i.test(partHeader(part, "content-disposition"));
  const isAttachment = (part) => !children(part) && !!nameOf(part) && /^\s*attachment\b/i.test(partHeader(part, "content-disposition"));
  const isInlineImage = (part) => !children(part) && mimeOf(part).startsWith("image/") && /^\s*inline\b/i.test(partHeader(part, "content-disposition")) && partHeader(part, "content-id") !== "";
  const relatedBody = (part) => {
    const kids = part && mimeOf(part) === "multipart/related" && !/^\s*attachment\b/i.test(partHeader(part, "content-disposition")) ? children(part) : null;
    if (!kids || /;\s*start\s*=/i.test(partHeader(part, "content-type")) || !isBody(kids[0]) || mimeOf(kids[0]) !== "text/html")
      return null;
    if (!kids.slice(1).every(isInlineImage))
      return null;
    attachments.push(...kids.slice(1).map((k) => `${nameOf(k) || "unnamed image"} (shown in the message)`));
    return kids[0];
  };
  const top = children(root);
  let body = null;
  if (isBody(root))
    body = root;
  else if (mimeOf(root) === "multipart/related")
    body = relatedBody(root);
  else if (mimeOf(root) === "multipart/mixed" && top && top.slice(1).every(isAttachment) && !/^\s*attachment\b/i.test(partHeader(root, "content-disposition"))) {
    body = isBody(top[0]) ? top[0] : relatedBody(top[0]);
    if (body)
      attachments.push(...top.slice(1).map(nameOf));
  }
  if (!body)
    warnings.push(DRAFT_NOT_GWS_SHAPED);
  if (body && mimeOf(body) === "text/plain" && /;\s*format\s*=\s*"?flowed/i.test(partHeader(body, "content-type")))
    warnings.push(DRAFT_NOT_GWS_SHAPED);
  const source = body ? decodedPart(body) : null;
  if (body && source === null)
    warnings.push("\u26A0\uFE0F The text of this draft could not be decoded, so it is not shown. Check the draft before approving.");
  const html = body !== null && mimeOf(body) === "text/html";
  const text = source ? html ? htmlToText(source) : source.trim() : "";
  const length = html && (source?.length ?? 0) > HTML_MAX_CHARS ? null : [...text].length;
  const fields = Object.values(envelope);
  if ([text, ...fields, ...attachments].some((v) => HIDDEN_OR_BIDI.test(v.replace(EMOJI_JOINERS, "$1")))) {
    warnings.push("\u26A0\uFE0F This draft holds invisible or direction-changing characters, so recipients may read it differently from this card.");
  }
  if (fields.some((v) => FIELD_MARKUP.test(v) || CHAT_MENTION.test(v))) {
    warnings.push("\u26A0\uFE0F A header in this draft holds characters chat formatting may change, so it may not read here exactly as sent.");
  }
  return { envelope, text, length, html, source: source ?? "", attachments, warnings: [...new Set(warnings)] };
}
function draftChangedSince(binding, gwsBin = GWS_BIN) {
  const now = readDraft(binding, "minimal", gwsBin);
  if (now === null) {
    return `Email send refused: draft ${binding.draftId} could not be re-read to confirm it is the version that was ` + "approved. Ask for approval again with the same command.";
  }
  if (now.message.id === binding.messageId)
    return null;
  return `Email send refused: draft ${binding.draftId} was edited after its approval card was shown, so the approval ` + "does not cover what it holds now. Ask for approval again with the same command; the new card shows the current draft.";
}
var FALLBACK_SCAN_CHARS = 64 * 1024;
var SEND_VERB = /^\+(send|reply|reply-all|forward)$/;
function gwsGmailCalls(view) {
  const calls = [];
  for (const c of view.commands) {
    const texts = [c.name, ...c.argTexts];
    const values = texts.map((t) => evalWord(t, view, c.pos).value);
    const at = values.indexOf("gws");
    if (at < 0 || values[at + 1] !== "gmail")
      continue;
    const rest = values.slice(at + 2);
    const helper = rest[0]?.match(SEND_VERB)?.[1];
    const raw = rest[0] === "users" && (rest[1] === "messages" || rest[1] === "drafts") && rest[2] === "send";
    const skip = at + 2 + (helper ? 1 : raw ? 3 : 0);
    calls.push({ verb: helper ?? (raw ? "send" : null), verbText: texts[at + 2] ?? "", helper: !!helper, texts: texts.slice(skip), values: values.slice(skip), pos: c.pos });
  }
  return calls;
}
function argTexts(call, flag) {
  const out = [];
  call.values.forEach((v, i) => {
    if (v === flag && i + 1 < call.texts.length)
      out.push(call.texts[i + 1]);
    else if (v.startsWith(`${flag}=`))
      out.push(call.texts[i].replace(/^[^=]*=/, ""));
  });
  return out;
}
function resolveBody(text, view, pos, cwd, evaluated) {
  if (text === undefined)
    return { text: null, note: "No `--body` was given." };
  const name = soleVariable(text);
  if (name) {
    const value = view.valueAt(name, pos);
    if (value?.kind === "text" && !text.startsWith('"') && /\s/.test(value.value)) {
      return { text: null, note: `${code(text)} is unquoted, so the shell splits it into several arguments; the text sent is not what it holds.` };
    }
    if (value?.kind === "text")
      return { text: value.value };
    if (value?.kind === "file") {
      const file = readBodyFile(value.path, cwd);
      return file === null ? { text: null, note: `The text is read from ${code(value.path)} when the command runs; that file is not shown here (missing, not an email-type file, or outside the working directories).` } : { text: file, note: `Read from ${code(value.path)} when approval was requested.` };
    }
    return { text: null, note: `The text comes from ${code(text)}, which is only set when the command runs.` };
  }
  return { text: evaluated(text) };
}

// plugins/workflow-agents/hooks/guards/file-protection-core.ts
import { existsSync, readFileSync as readFileSync2, readlinkSync, realpathSync as realpathSync3 } from "fs";
import { homedir as homedir2, userInfo } from "os";
import { dirname as dirname3, join as join3, posix } from "path";
import { fileURLToPath } from "url";
var ALLOWED_FILES = [
  ".env.example",
  ".env.sample",
  ".env.template",
  ".gitignore",
  ".dockerignore"
];
var GATE_SETTING_FILES = [
  "lab-scope.local.json",
  "dev-scope.local.json",
  "merge-scope.local.json",
  "send-scope.local.json",
  "response-secrets.local.json"
];
var PROTECTED_SEGMENTS = [
  ".git/",
  ".git\\",
  "package-lock.json",
  "yarn.lock",
  "pnpm-lock.yaml",
  ".env",
  ".env.local",
  ".env.production",
  ".env.development",
  ".public-boundary-allowlist.json",
  ".public-boundary-baseline.json",
  ...GATE_SETTING_FILES
];
var PROTECTED_GLOBS = [/(?:^|\/)infra\/terraform\//, /(?:^|\/)terraform\//];
var EDIT_TOOLS = new Set([
  "Edit",
  "MultiEdit",
  "Write",
  "edit",
  "write",
  "write_file",
  "create_file",
  "apply_patch"
]);
var GIT_METADATA = /(?:^|\/)\.git(?:\/|$)/;
function normalizeEditPath(path, cwd) {
  const p = path.replace(/\\/g, "/");
  const absolute = p.startsWith("/") || /^[A-Za-z]:\//.test(p);
  return posix.normalize(cwd && !absolute ? `${cwd.replace(/\\/g, "/")}/${p}` : p);
}
var PATH_MAX = 4096;
function expandHome(path) {
  const home = process.env.HOME || homedir2();
  return path.replace(/^(?:~([\w.-]*)|\$HOME|\$\{HOME\})(?=\/|$)/, (whole, user) => !user || user === (process.env.USER || userInfo().username) ? home : whole);
}
var SYMLINK_MAX = 40;
function realTarget(path, hops = 0) {
  if (path.length > PATH_MAX)
    return path;
  const parts = path.split("/").filter(Boolean);
  let real = "/";
  for (const [i, part] of parts.entries()) {
    try {
      real = realpathSync3(join3(real, part));
    } catch {
      let link;
      try {
        link = readlinkSync(join3(real, part));
      } catch {
        return join3(real, ...parts.slice(i));
      }
      if (hops >= SYMLINK_MAX)
        return join3(real, ...parts.slice(i));
      return realTarget(posix.resolve(real, link, ...parts.slice(i + 1)), hops + 1);
    }
  }
  return real;
}
function marketplaceSource(here) {
  const cache = /^(.*)\/plugins\/cache\/([^/]+)\//.exec(here);
  if (!cache)
    return null;
  const [, home, name] = cache;
  const records = [
    [join3(home, "plugins", "known_marketplaces.json"), (text) => {
      const entry = JSON.parse(text)[name];
      return entry === undefined ? undefined : typeof entry?.installLocation === "string" ? entry.installLocation : null;
    }],
    [join3(home, "config.toml"), (text) => {
      const entry = globalThis.Bun.TOML.parse(text).marketplaces?.[name];
      if (entry === undefined)
        return;
      if (entry.source_type !== undefined && entry.source_type !== "local")
        return;
      if (entry.source_type === "local")
        return typeof entry.source === "string" ? entry.source : null;
      if (typeof entry.source === "string" && /^file:/i.test(entry.source))
        return null;
      return typeof entry.source === "string" && !/^[a-z][\w+.-]*:\/\//i.test(entry.source) ? entry.source : undefined;
    }]
  ];
  for (const [file, read] of records) {
    if (!existsSync(file))
      continue;
    let source;
    try {
      source = read(readFileSync2(file, "utf8"));
    } catch {
      return { unread: `${file} can't be read` };
    }
    if (source === undefined)
      continue;
    if (typeof source !== "string" || !source.startsWith("/"))
      return { unread: `${file} names this marketplace without an absolute directory` };
    if (!existsSync(join3(source, ".claude-plugin", "marketplace.json")))
      return { unread: `${file} names ${source}, which holds no marketplace` };
    return { source: realTarget(source) };
  }
  return null;
}
function guardRoots(here) {
  for (let dir = here;dir !== dirname3(dir); dir = dirname3(dir)) {
    if (existsSync(join3(dir, ".claude-plugin", "marketplace.json")))
      return { roots: [dir] };
  }
  const copy = dirname3(dirname3(here));
  const found = marketplaceSource(here);
  if (found && "unread" in found)
    return { roots: [copy], unread: found.unread };
  return { roots: found ? [copy, found.source] : [copy] };
}
var GUARD_ROOTS = guardRoots(dirname3(realTarget(fileURLToPath(import.meta.url))));
var OWNER_LOCAL_FILE = /^[\w-]+\.local\.json[^/]*$/;
function isLiveGuardPath(resolved, guard) {
  if (!resolved.startsWith("/"))
    return false;
  if (guard.unread)
    return true;
  const paths = [resolved, realTarget(resolved)];
  return guard.roots.some((root) => paths.some((p) => p === root || p.startsWith(`${root}/`) && !OWNER_LOCAL_FILE.test(p.slice(root.length + 1))));
}
function editRefusal(path, cwd, guard = GUARD_ROOTS) {
  path = expandHome(path);
  if (guard.unread && normalizeEditPath(path, cwd).startsWith("/")) {
    return `file-protection \u2014 '${path}'. The guard can't tell which checkout it was installed from (${guard.unread}), so it refuses edits until that is fixed.`;
  }
  return isLiveGuardPath(normalizeEditPath(path, cwd), guard) ? `file-protection \u2014 '${path}'. This is the live guard or its source. Edit a worktree and open a PR.` : `file-protection \u2014 '${path}' is protected from automated edits.`;
}
function isProtectedEditPath(path, cwd, guard = GUARD_ROOTS) {
  if (!path)
    return false;
  const normalizedPath = normalizeEditPath(expandHome(path));
  const resolvedPath = cwd ? normalizeEditPath(expandHome(path), cwd) : normalizedPath;
  if (GIT_METADATA.test(resolvedPath) || isLiveGuardPath(resolvedPath, guard))
    return true;
  const real = resolvedPath.startsWith("/") ? realTarget(resolvedPath) : resolvedPath;
  const linked = real !== resolvedPath ? real : null;
  if (linked && GIT_METADATA.test(linked))
    return true;
  const names = linked ? [normalizedPath, linked.slice(linked.lastIndexOf("/"))] : [normalizedPath];
  if (names.every((name) => ALLOWED_FILES.some((allowed) => name.endsWith(allowed))))
    return false;
  for (const segment of PROTECTED_SEGMENTS) {
    if (names.some((name) => name.includes(segment.replace(/\\/g, "/"))))
      return true;
  }
  for (const pattern of PROTECTED_GLOBS) {
    if (pattern.test(resolvedPath) || linked && pattern.test(linked))
      return true;
  }
  return false;
}
var PATCH_HEADER = /^\*\*\* (Add File|Update File|Delete File|Move to):([\s\S]*)$/;
function filePathsFromPatch(text) {
  if (typeof text !== "string")
    return [];
  const paths = [];
  let inUpdate = false;
  for (const line of text.split(`
`)) {
    const m = (inUpdate ? line.trimEnd() : line.trim()).match(PATCH_HEADER);
    if (!m)
      continue;
    const path = m[2].trim();
    if (path)
      paths.push(path);
    if (m[1] !== "Move to")
      inUpdate = m[1] === "Update File";
  }
  return paths;
}
var PATCH_KEYS = ["patch", "patchText", "diff", "input", "command"];
var UNREADABLE_EDIT_TARGET = "(edit target not found in tool input)";
function editPathsFromToolInput(toolInput = {}) {
  const paths = [];
  for (const key of ["file_path", "path", "filePath"]) {
    const v = toolInput[key];
    if (typeof v === "string")
      paths.push(v);
  }
  for (const key of ["paths", "files"]) {
    const v = toolInput[key];
    if (Array.isArray(v)) {
      for (const item of v)
        if (typeof item === "string")
          paths.push(item);
    }
  }
  if (Array.isArray(toolInput.edits)) {
    for (const edit of toolInput.edits) {
      if (edit && typeof edit.file_path === "string")
        paths.push(edit.file_path);
      if (edit && typeof edit.path === "string")
        paths.push(edit.path);
    }
  }
  for (const key of PATCH_KEYS)
    paths.push(...filePathsFromPatch(toolInput[key]));
  return [...new Set(paths.filter(Boolean))];
}
function checkEditProtection(toolName, toolInput = {}, cwd) {
  if (!EDIT_TOOLS.has(toolName))
    return null;
  const paths = editPathsFromToolInput(toolInput);
  if (paths.length === 0)
    return UNREADABLE_EDIT_TARGET;
  return firstProtectedPath(paths, cwd);
}
function firstProtectedPath(paths, cwd) {
  for (const p of paths) {
    if (isProtectedEditPath(p, cwd))
      return p;
  }
  return null;
}

// plugins/workflow-agents/hooks/guards/block-destructive-core.ts
var NANOCLAW_OUTBOUND_DB = "/workspace/outbound.db";
var NANOCLAW_INBOUND_DB = "/workspace/inbound.db";
var IS_NANOCLAW = existsSync2(NANOCLAW_OUTBOUND_DB) && existsSync2(NANOCLAW_INBOUND_DB);
var SQL_WORD_BUDGET = 256;
function flattenInput(root, script) {
  if (!root)
    return { texts: [], catFiles: [] };
  const cached = flattened.get(root);
  if (cached)
    return cached;
  const texts = [];
  const catFiles = [];
  const seen = new Set;
  const textSeen = new Set;
  const stack = [[root, true]];
  let over = false;
  while (stack.length) {
    const [node, withFiles] = stack.pop();
    if (withFiles ? seen.has(node) : textSeen.has(node) || seen.has(node))
      continue;
    (withFiles ? seen : textSeen).add(node);
    if (!spendTrace(script, 1 + textSize(node.texts) + node.catFiles.length)) {
      over = true;
      break;
    }
    texts.push(...node.texts);
    if (node.unknown) {
      over = true;
      break;
    }
    for (const emitter of node.emitters ?? []) {
      const expanded = expandedEmitter(emitter);
      if (expanded === null)
        over = true;
      else
        texts.push(...emittedText(expanded));
    }
    if (over)
      break;
    if (withFiles)
      catFiles.push(...node.catFiles);
    for (const next of node.from ?? [])
      stack.push([next, withFiles]);
    for (const next of node.textFrom ?? [])
      stack.push([next, false]);
  }
  const result = { texts, catFiles, ...over ? { over } : {} };
  flattened.set(root, result);
  return result;
}
var flattened = new WeakMap;
var heredocWord = (t) => ({ word: `"${t.replace(/(["\\])/g, "\\$1")}"`, plain: t });
var heredocBodyWord = (t) => ({
  word: `"${t.replace(/\\[\s\S]|"/g, (m) => m === '"' ? "\\\"" : m === "\\\"" ? "\\\\\\\"" : m)}"`,
  plain: t
});
function argumentWords(cmd, joinSplit = false) {
  const script = cmd.script;
  if (cmd.pos === undefined || !script || !cmd.args.some((a) => /[$`]/.test(a)))
    return [];
  if (cmd.argsAreValues)
    return cmd.args.map((a) => ({ ...heredocWord(a), joinSplit }));
  script.view ??= viewShell(script.command);
  const texts = script.view.commandAt(cmd.pos)?.argTexts?.flatMap((t) => t.includes("{") ? braceExpand(t)?.filter((w) => w !== "") ?? [t] : [t]);
  if (!texts || texts.length < cmd.args.length)
    return [];
  return texts.slice(texts.length - cmd.args.length).map((word, i) => ({ word, plain: cmd.args[i], joinSplit }));
}
function expandWords(words, cmd) {
  const out = [];
  const script = cmd.script;
  if (cmd.pos === undefined || !script)
    return out;
  for (const { word, plain, joinSplit } of words) {
    if (!/[$`]/.test(word))
      continue;
    script.wordBudget ??= SQL_WORD_BUDGET;
    if (script.wordBudget-- <= 0)
      return null;
    script.view ??= viewShell(script.command);
    const r = evalWord(word, script.view, cmd.pos, false, joinSplit);
    if (r.value === plain)
      continue;
    if (!spendTrace(script, r.value.length))
      return null;
    out.push(r.value);
  }
  return out;
}
function expandedEmitter(cmd) {
  const words = argumentWords(cmd, true);
  const args = [...cmd.args];
  const values = [];
  const argv = [];
  for (let i = 0;i < words.length; i++) {
    const e = expandWords([words[i]], cmd);
    if (e === null)
      return null;
    if (e.length)
      args[i] = e[0];
    const quoted = /^"[\s\S]*"$/.test(words[i].word) || /^'[\s\S]*'$/.test(words[i].word);
    const atOptions = argv.every((t) => /^-[neE]+$/.test(t));
    argv.push(...e.length && !quoted ? e[0].split(/\s+/).filter(Boolean) : [args[i]]);
    if (cmd.name !== "echo" && cmd.name !== "printf")
      continue;
    const unquoted = !/^"[\s\S]*"$/.test(words[i].word);
    values.push(...e.flatMap((v) => unquoted && atOptions && cmd.name === "echo" ? [v, v.replace(/^(?:-[neE]+\s+)+/, "")] : [v]));
  }
  if (cmd.name === "printf" && /^-v/.test(argv[0] ?? ""))
    return { ...cmd, args: [], stdinTexts: [] };
  const stdin = expandWords(cmd.stdinExpanded ?? [], cmd);
  return stdin === null ? null : { ...cmd, args, stdinTexts: [...cmd.stdinTexts ?? [], ...stdin, ...values] };
}
function spendTrace(script, n) {
  if (!script)
    return true;
  script.traceBudget = (script.traceBudget ?? SQL_TRACE_BUDGET) - n;
  return script.traceBudget >= 0;
}
var SQL_TRACE_BUDGET = 4000000;
function textSize(texts) {
  let n = 0;
  for (const t of texts)
    n += t.length;
  return n;
}
var GIT_CLONE_RE = /\bgit\s+clone\b/;
var GIT_CLONE_MANAGED_DIR_RE = /\/workspace\/(?:agent|worktrees|workgroup|global|extra|thread|plugins)\b/;
var GIT_CLONE_BLOCK_REASON = "Ad-hoc `git clone` into a managed dir (/workspace/{agent,worktrees,workgroup,...}) is blocked. Use the `create_worktree` MCP tool for an existing repo, or `clone_repo` to add a new one. If the clone is ephemeral, keep the entire command within /tmp.";
var SNAPSHOT_GIT_MUTATION_VERBS = new Set([
  "checkout",
  "switch",
  "commit",
  "reset",
  "restore",
  "clean",
  "merge",
  "rebase",
  "cherry-pick",
  "stash",
  "am",
  "apply",
  "update-ref",
  "branch",
  "worktree"
]);
var SNAPSHOT_ROOT = "/workspace/workgroup";
var SNAPSHOT_NON_REPO_DIRS = new Set([".worktrees", "memory", "artifacts", "claims"]);
var SNAPSHOT_GIT_MUTATION_BLOCK_REASON = "Git working-tree mutations under /workspace/workgroup/<repo> are blocked: that path is a read-only snapshot of origin/HEAD maintained by the host. Use `create_worktree` and work in /workspace/worktrees/<repo>; shared long-lived checkouts belong under /workspace/workgroup/.worktrees/.";
function isSnapshotRepoPath(p) {
  if (!p.startsWith("/"))
    return false;
  const normalized = pathResolve2(p);
  if (!normalized.startsWith(`${SNAPSHOT_ROOT}/`))
    return false;
  const first = normalized.slice(SNAPSHOT_ROOT.length + 1).split("/")[0];
  return first !== "" && !SNAPSHOT_NON_REPO_DIRS.has(first);
}
function freshShellState() {
  return { dirs: new Set, prev: new Set, vars: new Map, stack: [] };
}
function forkShellState(state) {
  return {
    dirs: new Set(state.dirs),
    prev: new Set(state.prev),
    vars: new Map([...state.vars].map(([k, v]) => [k, new Set(v)])),
    stack: state.stack.map((d) => new Set(d))
  };
}
function mergeShellState(into, other) {
  for (const d of other.dirs)
    into.dirs.add(d);
  for (const d of other.prev)
    into.prev.add(d);
  for (const [k, v] of other.vars) {
    const merged = into.vars.get(k) ?? new Set;
    for (const value of v)
      merged.add(value);
    into.vars.set(k, merged);
  }
  other.stack.forEach((level, i) => {
    if (!into.stack[i])
      into.stack[i] = new Set;
    for (const d of level)
      into.stack[i].add(d);
  });
}
function isLiteralShellValue(value) {
  return typeof value === "string" && value !== "" && !value.includes("$") && !value.includes("`");
}
function resolveWord(word, bases, state) {
  const ref = word.match(EXACT_VARIABLE_REFERENCE);
  const variable = ref?.[1] || ref?.[2];
  const values = variable ? [...state.vars.get(variable) ?? []] : [word];
  const out = new Set;
  for (const value of values) {
    if (!isLiteralShellValue(value))
      continue;
    if (value.startsWith("/"))
      out.add(pathResolve2(value));
    else
      for (const base of bases)
        out.add(pathResolve2(base, value));
  }
  return out;
}
function gitTargets(cmd, state) {
  const targets = new Set;
  const sub = gitSubcommandIndex(cmd.args);
  let dirs = cmd.chdir !== undefined ? resolveWord(cmd.chdir, state.dirs, state) : state.dirs;
  const pathOptions = [];
  for (let i = 0;i < sub; i++) {
    const arg = cmd.args[i];
    const eq = arg.match(/^--(?:git-dir|work-tree)=(.*)$/);
    if (eq) {
      pathOptions.push(eq[1]);
      continue;
    }
    if (arg === "-C")
      dirs = resolveWord(cmd.args[i + 1] ?? "", dirs, state);
    else if (arg === "--git-dir" || arg === "--work-tree")
      pathOptions.push(cmd.args[i + 1] ?? "");
    else
      continue;
    i += 1;
  }
  const add = (set) => {
    for (const t of set)
      targets.add(t);
  };
  for (const option of pathOptions)
    add(resolveWord(option, dirs, state));
  for (const assignment of cmd.env ?? []) {
    const [name, ...rest] = assignment.split("=");
    if (name === "GIT_DIR" || name === "GIT_WORK_TREE")
      add(resolveWord(rest.join("="), dirs, state));
  }
  add(dirs);
  if (cmd.args[sub] === "worktree") {
    for (const arg of cmd.args.slice(sub + 1)) {
      if (!arg.startsWith("-"))
        add(resolveWord(arg, dirs, state));
    }
  }
  return targets;
}
var SHELL_DECLARATION_BUILTINS = new Set(["export", "declare", "typeset", "readonly", "local"]);
function setShellVariable(state, name, value) {
  state.vars.set(name, isLiteralShellValue(value) ? new Set([value]) : new Set);
}
function unwrapExec(cmd) {
  let i = 0;
  while (i < cmd.args.length && cmd.args[i].startsWith("-"))
    i += cmd.args[i] === "-a" ? 2 : 1;
  if (i >= cmd.args.length)
    return null;
  return { ...cmd, name: cmd.args[i].replace(/^.*\//, ""), args: cmd.args.slice(i + 1) };
}
function snapshotMutationIn(cmd, state) {
  if (cmd.name === "exec") {
    const inner = unwrapExec(cmd);
    return inner ? snapshotMutationIn(inner, state) : false;
  }
  if (cmd.name === "unset") {
    for (const name of cmd.args)
      if (!name.startsWith("-"))
        state.vars.delete(name);
    return false;
  }
  if (SHELL_DECLARATION_BUILTINS.has(cmd.name)) {
    for (const arg of cmd.args) {
      const m = arg.match(/^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/s);
      if (m)
        setShellVariable(state, m[1], m[2]);
    }
    return false;
  }
  const operand = cmd.args.find((a) => !a.startsWith("-"));
  if (cmd.name === "cd") {
    const next = cmd.args.includes("-") ? state.prev : operand ? resolveWord(operand, state.dirs, state) : new Set;
    state.prev = state.dirs;
    state.dirs = next;
    return false;
  }
  if (cmd.name === "pushd") {
    state.stack.push(state.dirs);
    state.dirs = operand ? resolveWord(operand, state.dirs, state) : new Set;
    return false;
  }
  if (cmd.name === "popd") {
    state.dirs = state.stack.pop() ?? new Set;
    return false;
  }
  if (cmd.name !== "git")
    return false;
  const verb = cmd.args[gitSubcommandIndex(cmd.args)];
  if (!verb || !SNAPSHOT_GIT_MUTATION_VERBS.has(verb))
    return false;
  return [...gitTargets(cmd, state)].some(isSnapshotRepoPath);
}
function commandSubstitutionScripts(node, out = []) {
  if (!node || typeof node !== "object")
    return out;
  if (Array.isArray(node)) {
    for (const child of node)
      commandSubstitutionScripts(child, out);
    return out;
  }
  const record = node;
  if (record.script && typeof record.script === "object") {
    out.push(record.script);
    return out;
  }
  commandSubstitutionScripts(record.parts, out);
  for (const value of Object.values(record))
    commandSubstitutionScripts(value, out);
  return out;
}
function walkSnapshotNode(node, state) {
  if (!node)
    return false;
  if (node.type === "Command") {
    const words = [node.name, node.prefix, node.suffix, node.redirects];
    if (commandSubstitutionScripts(words).some((script) => walkSnapshotNode(script, forkShellState(state))))
      return true;
    if (!node.name) {
      for (const a of node.prefix || []) {
        if (a?.type === "Assignment" && typeof a.name === "string")
          setShellVariable(state, a.name, a.value?.value);
      }
      return false;
    }
    const resolved = resolveCommand(node);
    return resolved ? snapshotMutationIn(resolved, state) : false;
  }
  if (node.type === "Subshell")
    return walkSnapshotNode(node.body, forkShellState(state));
  if (node.type === "Pipeline" && (node.commands || []).length > 1) {
    return node.commands.some((c) => walkSnapshotNode(c, forkShellState(state)));
  }
  if (node.type === "AndOr") {
    const elements = node.commands || [];
    const stops = [];
    let input = forkShellState(state);
    for (let i = 0;i < elements.length; i++) {
      const before = forkShellState(input);
      if (walkSnapshotNode(elements[i], input))
        return true;
      const failed = forkShellState(before);
      mergeShellState(failed, input);
      const op = node.operators?.[i];
      if (op === "&&") {
        stops.push(failed);
        continue;
      }
      if (op === "||") {
        stops.push(input);
        input = failed;
        continue;
      }
      stops.push(input, failed);
    }
    const out = freshShellState();
    for (const stop of stops)
      mergeShellState(out, stop);
    Object.assign(state, out);
    return false;
  }
  const alternatives = (branches, includeSkip) => {
    const out = includeSkip ? forkShellState(state) : freshShellState();
    for (const branch of branches) {
      const ran = forkShellState(state);
      if (walkSnapshotNode(branch, ran))
        return true;
      mergeShellState(out, ran);
    }
    Object.assign(state, out);
    return false;
  };
  if (node.type === "If") {
    if (walkSnapshotNode(node.clause, state))
      return true;
    return alternatives([node.then, node.else], !node.else);
  }
  if (node.type === "While") {
    if (walkSnapshotNode(node.clause, state))
      return true;
    return alternatives([node.body], true);
  }
  if (node.type === "For")
    return alternatives([node.body], true);
  if (node.type === "Case")
    return alternatives((node.items || []).map((item) => item.body), true);
  if (node.type === "Function")
    return walkSnapshotNode(node.body, forkShellState(state));
  for (const child of node.commands || [])
    if (walkSnapshotNode(child, state))
      return true;
  for (const key of ["command", "body"]) {
    if (walkSnapshotNode(node[key], state))
      return true;
  }
  return false;
}
function evaluateSnapshotGitMutation(command) {
  if (!command)
    return { action: "allow" };
  let blocked;
  try {
    blocked = walkSnapshotNode(parseShell(command), freshShellState());
  } catch (e) {
    const state = freshShellState();
    blocked = fallbackExtract(command).some((cmd) => snapshotMutationIn(cmd, state));
    if (e instanceof ShellParseError && e.script)
      blocked ||= walkSnapshotNode(e.script, freshShellState());
  }
  return blocked ? { action: "block", reason: SNAPSHOT_GIT_MUTATION_BLOCK_REASON } : { action: "allow" };
}
function evaluateGitCloneDestination(command) {
  if (!command || !GIT_CLONE_RE.test(withoutStoredHeredocs(command)))
    return { action: "allow" };
  if (GIT_CLONE_MANAGED_DIR_RE.test(command)) {
    return { action: "block", reason: GIT_CLONE_BLOCK_REASON };
  }
  return { action: "allow" };
}
var SELF_APPROVAL_RE = /\.claude-destructive-gate/;
var SELF_APPROVAL_BLOCK_REASON = "Self-approval of destructive operation gates is not allowed. Approval must come from the user via the chat channel, not by writing .claude-destructive-gate yourself.";
function evaluateSelfApproval(command) {
  if (!command)
    return { action: "allow" };
  if (SELF_APPROVAL_RE.test(command)) {
    return { action: "block", reason: SELF_APPROVAL_BLOCK_REASON };
  }
  return { action: "allow" };
}
var SNOWFLAKE_CONNECTOR_EXEC_RE = /\bpython[23]?\b.*\bsnowflake[._]connector\b/i;
var SNOWFLAKE_CONNECTOR_BLOCK_REASON = "Direct use of Python snowflake.connector is blocked. Use `snow sql` for ad-hoc queries. If `snow` isn't working, report the error rather than falling back to the Python connector.";
function evaluateSnowflakeConnector(command) {
  if (!command)
    return { action: "allow" };
  if (SNOWFLAKE_CONNECTOR_EXEC_RE.test(withoutStoredHeredocs(command))) {
    return { action: "block", reason: SNOWFLAKE_CONNECTOR_BLOCK_REASON };
  }
  return { action: "allow" };
}
var HOME = homedir3();
var SHELLS = new Set(["bash", "sh", "zsh", "dash", "ksh", "fish"]);
var WRAPPERS = new Set([
  "sudo",
  "env",
  "command",
  "builtin",
  "nohup",
  "time",
  "nice",
  "timeout",
  "gtimeout",
  "stdbuf",
  "setsid",
  "onecli",
  "pnpm",
  "yarn",
  "npx",
  "bunx",
  "exec"
]);
var PROTECTED_HOME_DIRS = [
  "Documents",
  "Desktop",
  "Downloads",
  "Library",
  "Pictures",
  "Music",
  "Movies",
  ".ssh",
  ".gnupg",
  ".aws",
  ".kube",
  ".docker",
  ".1password",
  ".claude",
  ".codex",
  ".agents",
  ".cursor",
  ".nvm",
  ".cargo",
  ".npm",
  ".config"
];
var SAFE_PATH_PATTERNS = [
  /(?:^|\/)tmp(?:\/|$)/,
  /(?:^|\/)node_modules(?:\/|$)/,
  /(?:^|\/)\.next(?:\/|$)/,
  /(?:^|\/)dist(?:\/|$)/,
  /(?:^|\/)build(?:\/|$)/,
  /(?:^|\/)\.cache(?:\/|$)/,
  /(?:^|\/)out(?:\/|$)/,
  /(?:^|\/)coverage(?:\/|$)/,
  /(?:^|\/)\.turbo(?:\/|$)/,
  /(?:^|\/)__pycache__(?:\/|$)/,
  /(?:^|\/)\.pytest_cache(?:\/|$)/,
  /(?:^|\/)\.mypy_cache(?:\/|$)/,
  /(?:^|\/)storybook-static(?:\/|$)/
];
var DDL_DROP_TARGETS = "(?:TABLE|SCHEMA|DATABASE|VIEW|PROCEDURE|FUNCTION|OWNED|TRIGGER|INDEX|MATERIALIZED\\s+VIEW|TAG)";
var POLICY_HOST_OBJECTS = "(?:TABLE|VIEW|SCHEMA|DATABASE|TAG|ACCOUNT|USER|ROLE|WAREHOUSE|STAGE|MATERIALIZED|DYNAMIC|EXTERNAL|ICEBERG|EVENT|HYBRID)";
var DESTRUCTIVE_SQL_PATTERNS = [
  { rx: new RegExp(`^DROP\\s+${DDL_DROP_TARGETS}\\b`, "i"), label: "DROP" },
  { rx: /^TRUNCATE\b(?!\s*\()/i, label: "TRUNCATE" },
  { rx: /^DELETE\s+FROM\b/i, label: "DELETE FROM" },
  { rx: /^COPY\s+INTO\b(?![\s\S]*\bVALIDATION_MODE\s*=)[\s\S]*\bPURGE\s*=\s*TRUE\b/i, label: "COPY \u2026 PURGE = TRUE" },
  { rx: /^CREATE\s+OR\s+REPLACE\b/i, label: "CREATE OR REPLACE" },
  { rx: /^INSERT\s+OVERWRITE\b/i, label: "INSERT OVERWRITE" },
  { rx: /^MERGE\s+INTO\b/i, label: "MERGE" },
  { rx: /^ALTER\b[\s\S]*\bDROP\b/i, label: "ALTER ... DROP" },
  { rx: /^ALTER\b[\s\S]*\bSWAP\s+WITH\b/i, label: "ALTER ... SWAP WITH" },
  { rx: /^ALTER\b[\s\S]*\bRENAME\s+TO\b/i, label: "ALTER ... RENAME TO" },
  { rx: /^GRANT\s+OWNERSHIP\b/i, label: "GRANT OWNERSHIP" },
  { rx: /^DROP\s+(?:[A-Z]+\s+){1,2}POLICY\b/i, label: "DROP POLICY" },
  { rx: new RegExp(`^ALTER\\s+(?!${POLICY_HOST_OBJECTS}\\s)(?:[A-Z]+\\s+){1,2}POLICY\\b`, "i"), label: "ALTER POLICY" },
  { rx: /^ALTER\b[\s\S]*\bUNSET\s+(?:[A-Z]+\s+){0,2}(?:POLICY|TAG)\b/i, label: "ALTER ... UNSET POLICY" },
  { rx: /^ALTER\b[\s\S]*\bUNSET\b[\s\S]*\b[A-Z]+_POLICY\b/i, label: "ALTER ... UNSET POLICY" },
  { rx: /^ALTER\b[\s\S]*\bSET\s+(?:[A-Z]+\s+){1,2}POLICY\b[\s\S]*?(?<![.\w])FORCE\s*(?:,|$)/i, label: "ALTER ... SET POLICY FORCE" },
  { rx: /^ALTER\b[\s\S]*\bSET\b[\s\S]*\b[A-Z]+_POLICY\s*=/i, label: "ALTER ... SET POLICY parameter" },
  { rx: /^ALTER\b[\s\S]*\bSET\s+TAG\b/i, label: "ALTER ... SET TAG" }
];
var PG_PRIVILEGE_SQL_PATTERNS = [
  { rx: /^CREATE\s+(?:ROLE|GROUP|USER(?!\s+MAPPING\b))\b/i, label: "CREATE ROLE" },
  { rx: /^ALTER\s+DEFAULT\s+PRIVILEGES\b/i, label: "ALTER DEFAULT PRIVILEGES" },
  { rx: /^ALTER\s+(?:ROLE|GROUP|USER(?!\s+MAPPING\b))\b/i, label: "ALTER ROLE" },
  { rx: /^DROP\s+(?:ROLE|GROUP|USER(?!\s+MAPPING\b))\b/i, label: "DROP ROLE" },
  { rx: /^DROP\s+OWNED\b/i, label: "DROP OWNED" },
  { rx: /^GRANT\b[\s\S]*?\bON\s+(?:DATABASE|TABLESPACE|PARAMETER)\b/i, label: "GRANT ON SHARED OBJECT" },
  { rx: /^REVOKE\b[\s\S]*?\bON\s+(?:DATABASE|TABLESPACE|PARAMETER)\b/i, label: "GRANT ON SHARED OBJECT" },
  { rx: /^ALTER\s+(?:DATABASE|TABLESPACE)\b[\s\S]*\bOWNER\s+TO\b/i, label: "ALTER DATABASE OWNER" },
  { rx: /^ALTER\s+POLICY\b/i, label: "ALTER POLICY" },
  { rx: /^CREATE\s+POLICY\b/i, label: "CREATE POLICY" },
  { rx: /^ALTER\s+(?:MATERIALIZED\s+VIEW|VIEW|TABLE)\b[\s\S]*\b(?:SET|RESET)\s*\([\s\S]*\bsecurity_(?:invoker|barrier)\b/i, label: "ALTER VIEW SECURITY" },
  { rx: /^DROP\s+POLICY\b/i, label: "DROP ROW SECURITY POLICY" },
  { rx: /^ALTER\s+TABLE\b[\s\S]*\bDISABLE\s+ROW\s+LEVEL\s+SECURITY\b/i, label: "DISABLE ROW LEVEL SECURITY" },
  { rx: /^ALTER\s+TABLE\b[\s\S]*\bNO\s+FORCE\s+ROW\s+LEVEL\s+SECURITY\b/i, label: "NO FORCE ROW LEVEL SECURITY" },
  { rx: /^ALTER\s+TABLE\b[\s\S]*\bFORCE\s+ROW\s+LEVEL\s+SECURITY\b/i, label: "FORCE ROW LEVEL SECURITY" },
  { rx: /^ALTER\s+TABLE\b[\s\S]*\bENABLE\s+ROW\s+LEVEL\s+SECURITY\b/i, label: "ENABLE ROW LEVEL SECURITY" },
  { rx: /^GRANT\s+(?![\s\S]*\bON\b)/i, label: "GRANT ROLE" },
  { rx: /^GRANT\s/i, label: "GRANT" },
  { rx: /^REVOKE\s+(?![\s\S]*\bON\b)/i, label: "REVOKE ROLE" },
  { rx: /^REVOKE\s/i, label: "REVOKE" },
  { rx: /^REASSIGN\s+OWNED\b/i, label: "REASSIGN OWNED" },
  { rx: /^ALTER\b[\s\S]*(?<!\bRENAME\s+(?:COLUMN\s+)?)\bOWNER\s+TO\b/i, label: "ALTER ... OWNER TO" },
  { rx: /^CREATE\b[\s\S]*?\b(?:FUNCTION|PROCEDURE)\b[\s\S]*\bSECURITY\s+DEFINER\b/i, label: "SECURITY DEFINER" },
  { rx: /^ALTER\s+(?:FUNCTION|PROCEDURE|ROUTINE)\b[\s\S]*\bSECURITY\s+DEFINER\b/i, label: "SECURITY DEFINER" },
  { rx: /^ALTER\s+(?:FUNCTION|PROCEDURE|ROUTINE)\b[\s\S]*\bSECURITY\s+INVOKER\b/i, label: "SECURITY INVOKER" }
];
var PG_SQL_PATTERNS = [...PG_PRIVILEGE_SQL_PATTERNS, ...DESTRUCTIVE_SQL_PATTERNS];
var PG_PRIVILEGE_LABELS = new Set(PG_PRIVILEGE_SQL_PATTERNS.map((p) => p.label));
var PG_CLUSTER_ROLE_LABELS = new Set(["CREATE ROLE", "ALTER ROLE", "DROP ROLE", "GRANT ROLE", "REVOKE ROLE", "REASSIGN OWNED", "DROP OWNED", "GRANT ON SHARED OBJECT", "ALTER DATABASE OWNER"]);
var BLOCK_LEAD = /^(?:<<\s*[A-Za-z_][\w$]*\s*>>\s*|(?:BEGIN|DECLARE|ELSE|LOOP|DO|REPEAT)\b\s*|(?:EXCEPTION\s+)?(?:IF|ELSEIF|ELSIF|CASE|WHEN)\b[\s\S]*?\bTHEN\b\s*|(?:FOR|WHILE)\b[\s\S]*?\b(?:DO|LOOP)\b\s*|(?:(?:LET\s+)?[A-Za-z_][\w$]*(?:\s+[A-Za-z_][\w$]*)?\s*(?::=|\bDEFAULT\b)\s*)?(?:ASYNC\s*)?\(\s*)/i;
var BLOCK_LEAD_MAX_STRIPS = 16;
var SCRIPT_BOUNDARY = /\b(?:BEGIN|THEN|ELSE|DO|LOOP|REPEAT)\b/gi;
var BOUNDARY_LEAD = /\s*(?:DECLARE\b\s*)?(?:(?:(?:LET\s+)?[A-Za-z_][\w$]*(?:\s+[A-Za-z_][\w$]*)?\s*(?::=|\bDEFAULT\b)\s*)?(?:ASYNC\s*)?\(\s*)*/iy;
var BOUNDARY_WORD = /([A-Za-z]+)\s*(\()?/y;
var SCRIPT_CANDIDATES_MAX = 500;
var SCRIPT_STATEMENTS_MAX = 32;
var TOO_COMPLEX = "SQL too complex to scan";
var UPDATE_LEADING = /^UPDATE\b/i;
var STATEMENT_VERBS = new Set(["UPDATE", ...PG_SQL_PATTERNS.map((p) => /^\^([A-Z]+)/.exec(p.rx.source)[1])]);
var HAS_WHERE = /\bWHERE\b/i;
var SQL_PREFILTER = /\b(?:DROP|TRUNCATE|DELETE|MERGE|UPDATE|INSERT|CREATE|ALTER|EXECUTE|GRANT|REVOKE|REASSIGN|PROCEDURE|DO|PURGE)\b/i;
var WITH_LEADING = /^WITH\b/i;
var WITH_PREFIX = /^WITH\s+(?:RECURSIVE\s+)?/i;
var CTE_NAME_AS = /^(?:"\s*"|"[^"]*"|`[^`]*`|[A-Za-z_][\w$]*)\s*(?:\([^)]*\))?\s+AS\s+(?:(?:NOT\s+)?MATERIALIZED\s+)?/i;
var DYNAMIC_SQL = /\b(?:(EXECUTE\s+IMMEDIATE)\b\s*|DO(?:\s+LANGUAGE\s+(\w+))?\s+|(EXECUTE)\b\s*)/gi;
var ROUTINE = /\b(?:(AS\s+PROCEDURE)|CREATE\s+(?:OR\s+REPLACE\s+)?(?:(?:SECURE|TEMP|TEMPORARY)\s+)*(?:PROCEDURE|FUNCTION))\b/gi;
var BODY_AS = /\bAS\s*(?=['$])/gi;
var SQL_BODY_LANGUAGE = /^(?:SQL|PLPGSQL)$/i;
var EXECUTE_IMMEDIATE_END = /^(?:$|;|\)|USING\b|INTO\b|\/\/)/i;
var UNREADABLE_EXECUTE_IMMEDIATE = "EXECUTE IMMEDIATE of SQL the guard can't read";
var UNREADABLE_BODY = "a procedure or DO body the guard can't read";
var PG_UNREADABLE_LABELS = new Set([UNREADABLE_EXECUTE_IMMEDIATE, UNREADABLE_BODY, TOO_COMPLEX]);
var DOLLAR_TAG = /^\$([A-Za-z0-9_]*)\$/;
var STATEMENT_PREVIEW_CHARS = 200;
var SQL_RECURSION_LIMIT = 3;
var DESTRUCTIVE_MONGO = /(?:\bdropDatabase\b|\.drop\s*\(|\.deleteMany\s*\(|\.remove\s*\()/i;
var SQL_CLIS = {
  psql: "PostgreSQL",
  mysql: "MySQL",
  duckdb: "DuckDB",
  sqlite3: "SQLite",
  sqlite: "SQLite"
};
function stripSqlLiteralsAndComments(sql) {
  return sqlSkeleton(sql).skeleton;
}
function nestedCommentClose(sql, start) {
  let depth = 0;
  for (let i = start;i < sql.length - 1; i++) {
    if (sql[i] === "/" && sql[i + 1] === "*") {
      depth++;
      i++;
    } else if (sql[i] === "*" && sql[i + 1] === "/") {
      if (--depth === 0)
        return i;
      i++;
    }
  }
  return -1;
}
function sqlSkeleton(sql, backslashEscapes = false, nestedComments = false, keepLiterals = false, literals) {
  const out = [];
  let openAt = -1;
  let i = 0;
  while (i < sql.length) {
    const c = sql[i];
    const c2 = sql.slice(i, i + 2);
    if (c2 === "--") {
      const nl = sql.indexOf(`
`, i);
      const end = nl < 0 ? sql.length : nl;
      out.push(" ".repeat(end - i));
      i = end;
      continue;
    }
    if (c2 === "/*") {
      const close = nestedComments ? nestedCommentClose(sql, i) : sql.indexOf("*/", i + 2);
      if (close < 0)
        openAt = i;
      const end = close < 0 ? sql.length : close + 2;
      out.push(" ".repeat(end - i));
      i = end;
      continue;
    }
    if (c === "'" || c === '"' || c === "`") {
      const quote = c;
      const start = i;
      const escapes = backslashEscapes && quote !== "`" || quote === "'" && /[Ee]/.test(sql[i - 1] ?? "") && !/[\w$]/.test(sql[i - 2] ?? "");
      let closed = false;
      i += 1;
      while (i < sql.length) {
        if (escapes && sql[i] === "\\") {
          i += 2;
          continue;
        }
        if (sql[i] === quote && sql[i + 1] === quote) {
          i += 2;
          continue;
        }
        if (sql[i] === quote) {
          i += 1;
          closed = true;
          break;
        }
        i += 1;
      }
      if (!closed)
        openAt = start;
      if (literals && closed && quote === "'") {
        const body = sql.slice(start + 1, i - 1);
        const value = escapes ? body.replace(/\\([\s\S])|''/g, (_all, ch) => ch === undefined ? "'" : { n: `
`, t: "\t", r: "\r", b: "\b", f: "\f" }[ch] ?? ch) : body.replace(/''/g, "'");
        literals.push({ start, end: i, value });
      }
      out.push(keepLiterals ? sql.slice(start, i) : quote + " ".repeat(Math.max(0, i - start - 2)) + quote);
      continue;
    }
    if (c === "$") {
      const m = sql.slice(i).match(DOLLAR_TAG);
      if (m) {
        const tag = m[0];
        const start = i + tag.length;
        const close = sql.indexOf(tag, start);
        if (close >= 0) {
          const end = close + tag.length;
          literals?.push({ start: i, end, value: sql.slice(start, close) });
          out.push(keepLiterals ? sql.slice(i, end) : tag + " ".repeat(close - start) + tag);
          i = end;
          continue;
        }
        openAt = i;
        out.push(" ".repeat(sql.length - i));
        i = sql.length;
        continue;
      }
    }
    out.push(c);
    i += 1;
  }
  return { skeleton: out.join(""), openAt };
}
function decomposeSqlSegment(skel) {
  const trimmed = skel.trim();
  if (!WITH_LEADING.test(trimmed))
    return [{ body: trimmed, isCTE: false }];
  const bodies = [];
  let s = trimmed.replace(WITH_PREFIX, "");
  while (s.length > 0) {
    const nameMatch = s.match(CTE_NAME_AS);
    if (!nameMatch)
      break;
    s = s.slice(nameMatch[0].length);
    if (s[0] !== "(")
      break;
    let depth = 1;
    let i = 1;
    while (i < s.length && depth > 0) {
      if (s[i] === "(")
        depth++;
      else if (s[i] === ")")
        depth--;
      if (depth > 0)
        i++;
    }
    if (depth !== 0)
      break;
    bodies.push({ body: s.slice(1, i).trim(), isCTE: true });
    s = s.slice(i + 1).trimStart();
    if (s[0] === ",") {
      s = s.slice(1).trimStart();
      continue;
    }
    break;
  }
  if (s.length > 0)
    bodies.push({ body: s.trim(), isCTE: false });
  return bodies;
}
function checkSqlBody(body, isCTE, postgres = false) {
  const whole = body.trim();
  let trimmed = whole;
  let scripted = false;
  for (let i = 0;i < BLOCK_LEAD_MAX_STRIPS && BLOCK_LEAD.test(trimmed); i++) {
    trimmed = trimmed.replace(BLOCK_LEAD, "").trim();
    scripted = true;
  }
  const found = checkStatement(trimmed, isCTE, postgres);
  if (found || !scripted)
    return found;
  let candidates = 0;
  let statements = 0;
  for (const m of whole.matchAll(SCRIPT_BOUNDARY)) {
    if (++candidates > SCRIPT_CANDIDATES_MAX)
      return { pattern: TOO_COMPLEX, statement: whole.slice(0, STATEMENT_PREVIEW_CHARS) };
    BOUNDARY_LEAD.lastIndex = m.index + m[0].length;
    BOUNDARY_LEAD.exec(whole);
    const at = BOUNDARY_LEAD.lastIndex;
    BOUNDARY_WORD.lastIndex = at;
    const word = BOUNDARY_WORD.exec(whole);
    if (!word || word[2] || !STATEMENT_VERBS.has(word[1].toUpperCase()))
      continue;
    if (++statements > SCRIPT_STATEMENTS_MAX)
      return { pattern: TOO_COMPLEX, statement: whole.slice(0, STATEMENT_PREVIEW_CHARS) };
    const inner = checkStatement(whole.slice(at), isCTE, postgres);
    if (inner)
      return inner;
  }
  return null;
}
function checkStatement(trimmed, isCTE, postgres) {
  if (!trimmed)
    return null;
  const preview = trimmed.slice(0, STATEMENT_PREVIEW_CHARS);
  for (const { rx, label } of postgres ? PG_SQL_PATTERNS : DESTRUCTIVE_SQL_PATTERNS) {
    if (rx.test(trimmed)) {
      return { pattern: isCTE ? `CTE-wrapped ${label}` : label, statement: preview };
    }
  }
  if (UPDATE_LEADING.test(trimmed) && !HAS_WHERE.test(trimmed)) {
    return {
      pattern: isCTE ? "CTE-wrapped UPDATE without WHERE" : "UPDATE without WHERE",
      statement: preview
    };
  }
  return null;
}
function literalAt(sql, at, backslash, quotedDecodes) {
  let c = sql[at];
  let start = at;
  let escapes = backslash;
  if ((c === "E" || c === "e") && sql[at + 1] === "'") {
    start = at + 1;
    c = "'";
    escapes = true;
  }
  if (c === "'" || c === '"' || c === "`") {
    let i = start + 1;
    while (i < sql.length) {
      if (escapes && sql[i] === "\\") {
        i += 2;
        continue;
      }
      if (sql[i] === c && sql[i + 1] === c) {
        i += 2;
        continue;
      }
      if (sql[i] === c)
        break;
      i++;
    }
    if (i >= sql.length)
      return null;
    const raw = sql.slice(start + 1, i);
    return { body: raw.split(c + c).join(c), end: i + 1, decoded: (escapes || quotedDecodes && c === "'") && raw.includes("\\") };
  }
  const tag = c === "$" ? sql.slice(at).match(DOLLAR_TAG)?.[0] : undefined;
  if (!tag)
    return null;
  const close = sql.indexOf(tag, at + tag.length);
  return close < 0 ? null : { body: sql.slice(at + tag.length, close), end: close + tag.length, decoded: false };
}
function findExecuteImmediateLiterals(originalSql, skeleton, { plpgsql = false, backslash = false } = {}) {
  const literals = [];
  const unreadable = [];
  const statementEnd = (from) => {
    const semi = skeleton.indexOf(";", from);
    return semi < 0 ? skeleton.length : semi;
  };
  DYNAMIC_SQL.lastIndex = 0;
  let m;
  while ((m = DYNAMIC_SQL.exec(skeleton)) !== null) {
    const isDo = m[1] === undefined && m[3] === undefined;
    if (m[3] !== undefined && !plpgsql)
      continue;
    const at = m.index + m[0].length;
    const quoted = isDo || originalSql[at] === "'" || originalSql[at] === "$" || /^[Ee]'/.test(originalSql.slice(at, at + 2));
    const literal = quoted ? literalAt(originalSql, at, backslash && !isDo, !isDo) : null;
    if (isDo) {
      if (!literal) {
        if (/^[Ee]'/.test(originalSql.slice(at, at + 2)))
          unreadable.push({ start: m.index, end: statementEnd(m.index), label: UNREADABLE_BODY });
        continue;
      }
      const language = m[2] ?? /^\s*LANGUAGE\s+(\w+)/i.exec(skeleton.slice(literal.end))?.[1];
      if (literal.decoded || language && !SQL_BODY_LANGUAGE.test(language)) {
        unreadable.push({ start: m.index, end: statementEnd(m.index), label: UNREADABLE_BODY });
        continue;
      }
      literals.push({ body: literal.body, plpgsql: true });
      continue;
    }
    const readable = literal && !literal.decoded && EXECUTE_IMMEDIATE_END.test(skeleton.slice(literal.end).trimStart());
    if (literal && !literal.decoded)
      literals.push({ body: literal.body, plpgsql });
    if (!readable)
      unreadable.push({ start: m.index, end: statementEnd(m.index), label: UNREADABLE_EXECUTE_IMMEDIATE });
  }
  const routines = [...skeleton.matchAll(ROUTINE)];
  routines.forEach((r, i) => {
    const runsNow = r[1] !== undefined;
    const end = Math.min(statementEnd(r.index), routines[i + 1]?.index ?? skeleton.length);
    BODY_AS.lastIndex = r.index + r[0].length;
    const as = BODY_AS.exec(skeleton);
    const literal = as && as.index < end ? literalAt(originalSql, as.index + as[0].length, backslash, true) : null;
    const language = /\bLANGUAGE\s+(\w+)/i.exec(skeleton.slice(r.index, end))?.[1];
    if (language && !SQL_BODY_LANGUAGE.test(language)) {
      if (runsNow)
        unreadable.push({ start: r.index, end, label: UNREADABLE_BODY });
      return;
    }
    if (!literal) {
      const atomic = /\bBEGIN\s+ATOMIC\b/i.exec(skeleton.slice(r.index));
      if (atomic)
        literals.push({ body: originalSql.slice(r.index + atomic.index + atomic[0].length), plpgsql: false });
      else if (runsNow)
        unreadable.push({ start: r.index, end, label: UNREADABLE_BODY });
      return;
    }
    if (literal.decoded) {
      unreadable.push({ start: r.index, end, label: UNREADABLE_BODY });
      return;
    }
    literals.push({ body: literal.body, plpgsql: /^PLPGSQL$/i.test(language ?? "") });
  });
  return { literals, unreadable };
}
function findDestructiveSqlStatement(sql, depth = 0, plpgsql = false, snowflake = false, postgres = false) {
  if (!SQL_PREFILTER.test(sql))
    return null;
  if (depth > SQL_RECURSION_LIMIT)
    return { pattern: UNREADABLE_EXECUTE_IMMEDIATE, statement: sql.trim().slice(0, STATEMENT_PREVIEW_CHARS) };
  const readings = sql.includes("\\") ? [false, true] : [false];
  for (const backslash of readings) {
    const skeleton = sqlSkeleton(sql, backslash, postgres).skeleton;
    for (const segment of skeleton.split(";")) {
      for (const { body, isCTE } of decomposeSqlSegment(segment)) {
        const match = checkSqlBody(body, isCTE, postgres);
        if (match)
          return match;
      }
    }
    const dynamic = findExecuteImmediateLiterals(sql, skeleton, { plpgsql, backslash });
    const opaque = dynamic.unreadable[0];
    if (opaque) {
      return { pattern: opaque.label, statement: sql.slice(opaque.start, opaque.end).trim().slice(0, STATEMENT_PREVIEW_CHARS) };
    }
    for (const literal of dynamic.literals) {
      const lexedBody = snowLexed(literal.body);
      const inner = findDestructiveSqlStatement(literal.body, depth + 1, literal.plpgsql, snowflake, postgres) ?? findDestructiveSqlStatement(lexedBody.text, depth + 1, literal.plpgsql, snowflake, postgres) ?? (snowflake && !lexedBody.exact ? destructiveKeywordAnywhere(literal.body) : null);
      if (inner) {
        return { pattern: `EXECUTE IMMEDIATE \u2192 ${inner.pattern}`, statement: inner.statement };
      }
    }
  }
  return null;
}
var SQL_FILE_MAX_BYTES = 1e6;
var SQL_FILES_MAX = 16;
var SQL_FILE_OPTIONS = {
  snow: ["-f", "--filename"],
  psql: ["-f", "--file"],
  duckdb: ["-f"]
};
var SQL_PRELUDE_OPTIONS = { duckdb: ["-init"], sqlite3: ["-init"], sqlite: ["-init"] };
var SQL_SHORT_VALUE_OPTIONS = { psql: "cdfFhLopPRTUv", mysql: "DehPSup", snow: "cDfopq" };
function snowReadsStdin(args) {
  const stdinFlag = args.some((a) => {
    if (a === "--stdin")
      return true;
    if (!/^-[A-Za-z]+$/.test(a))
      return false;
    const value = clusterValueOption("snow", a);
    return a.slice(1, value ? a.indexOf(value, 1) : a.length).includes("i");
  });
  return stdinFlag || optionValuesAt("snow", args, ["-q", "--query", "-f", "--filename"]).length === 0;
}
function clusterValueOption(client, word) {
  const spec = SQL_SHORT_VALUE_OPTIONS[client];
  if (!spec || !/^-[A-Za-z0-9?]/.test(word))
    return null;
  for (const ch of word.slice(1)) {
    if (spec.includes(ch))
      return ch;
    if (!/[A-Za-z0-9?]/.test(ch))
      return null;
  }
  return null;
}
var SQL_TEXT_OPTIONS = {
  snow: ["-q", "--query"],
  psql: ["-c", "--command"],
  mysql: ["-e", "--execute"],
  duckdb: ["-c", "-s"]
};
var SQL_INCLUDE = /(?=[!\\.s])(?<=^\s*)(!(?:source|load)|\\(?:ir|include_relative|i|include)|\.read|source)\s+('(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*"|[^\s;]+)/gim;
var SQL_INCLUDE_RELATIVE = new Set(["\\ir", "\\include_relative"]);
function sqlIncludes(text, includingFile, snow = false) {
  const files = snow ? snowIncludes(text).files : [];
  for (const form of snow ? [text, ...snowStatementLines(text)] : [text]) {
    for (const m of form.matchAll(SQL_INCLUDE)) {
      const raw = m[2];
      const name = /^['"]/.test(raw) ? raw.slice(1, -1).replace(/\\(.)/g, "$1") : raw;
      const file = includingFile && SQL_INCLUDE_RELATIVE.has(m[1]) && !name.startsWith("/") ? join4(dirname4(includingFile), name) : name;
      if (!files.includes(file))
        files.push(file);
    }
  }
  return files;
}
var SNOW_COMMAND = /^!(\w+)\s*["']?(.*?)["']?\s*(?:;|$)/i;
function snowIncludes(text) {
  const files = [];
  let unclear = null;
  for (const form of [text, ...snowStatementLines(text)]) {
    for (const line of form.split(`
`)) {
      const m = SNOW_COMMAND.exec(line.trim());
      if (!m || !["source", "load"].includes(m[1].toLowerCase()))
        continue;
      const args = m[2].trim();
      if (/^\w+?:\/\//.test(args))
        continue;
      if (/['"\\$`]|\/\*|:\/\//.test(args)) {
        unclear ??= args;
        continue;
      }
      const path = args.replace(/(?:--|\/\/)[\s\S]*$/, "").trim();
      if (path && !files.includes(path))
        files.push(path);
    }
  }
  return { files, unclear };
}
function snowStatementLines(text) {
  const { text: spliced, exact } = snowLexed(text, true, true);
  let out = "";
  for (let i = 0;i < spliced.length; i++) {
    const quote = spliced[i];
    let to = -1;
    if (spliced.startsWith("$$", i)) {
      const end = spliced.indexOf("$$", i + 2);
      to = end < 0 ? spliced.length : end + 2;
    } else if (quote === "'" || quote === '"') {
      let end = i + 1;
      while (end < spliced.length && spliced[end] !== quote)
        end += spliced[end] === "\\" && [quote, "\\"].includes(spliced[end + 1]) ? 2 : 1;
      to = Math.min(end + 1, spliced.length);
    }
    if (to < 0 && spliced.startsWith(";>", i)) {
      out += `;>
`;
      i++;
    } else if (to < 0 && spliced.startsWith("->>", i)) {
      out += `;
`;
      i += 2;
    } else if (to < 0) {
      out += spliced[i] === ";" ? `;
` : spliced[i];
    } else {
      out += spliced.slice(i, to);
      i = to - 1;
    }
  }
  return exact ? [out] : [out, text.replace(/;>?/g, (end) => `${end}
`)];
}
var SNOW_TEMPLATE_UNCHECKED = "Snowflake SQL with a template can't be checked: snow fills it in before it runs, from -D or its config, and the guard does not fill it in. If the SQL uses no snow variables (an & in a string, such as R&D, reads as one), run it with --enable-templating NONE as its only templating option, and snow runs it as written.";
var SNOW_TEMPLATE_MARK = /&|<%|\{\{|\{#/;
var SNOW_TEMPLATE_INCLUDE_FIX = "Snowflake SQL with a template in an include path (!source, !load) or where a statement starts can't be checked: which file or command snow runs depends on how it fills the template. Write the include path and the start of each statement without variables, or run it with --enable-templating NONE as its only templating option, and the guard reads the file as written.";
var SNOW_TEMPLATE_FIX = `${SNOW_TEMPLATE_UNCHECKED} If it uses snow variables or a {# #} comment, write the SQL as Snowflake should receive it, with each value in place of its template, and run that the same way; -D does not make a template checkable. The guard then reads the SQL snow runs, and a read-only query needs no approval. Never write a secret value into the SQL; if it needs one, or you don't know a value, stop and ask.`;
function optionValueAt(args, i, option, attached = true) {
  const a = args[i];
  if (a === option)
    return args[i + 1];
  if (!attached)
    return;
  if (option.startsWith("--"))
    return a.startsWith(`${option}=`) ? a.slice(option.length + 1) : undefined;
  return a.startsWith(option) && a.length > option.length && !a.startsWith("--") ? a.slice(option.length) : undefined;
}
var SINGLE_DASH_CLIENTS = new Set(["duckdb", "sqlite3", "sqlite"]);
function optionValuesAt(client, args, options) {
  const attaches = !SINGLE_DASH_CLIENTS.has(client);
  return args.flatMap((a, i) => options.flatMap((o) => {
    if (a === o)
      return [{ at: i + 1, skip: 0 }];
    if (!attaches)
      return [];
    if (o.startsWith("--")) {
      const [name] = a.split("=", 1);
      if (name !== o && !(client === "psql" && name.startsWith("--") && psqlLongName(name.slice(2)) === o.slice(2)))
        return [];
      return [a === name ? { at: i + 1, skip: 0 } : { at: i, skip: name.length + 1 }];
    }
    const letter = clusterValueOption(client, a) === o[1] ? a.indexOf(o[1], 1) : -1;
    return letter < 0 ? [] : [letter + 1 < a.length ? { at: i, skip: letter + 1 } : { at: i + 1, skip: 0 }];
  })).filter((v) => v.at < args.length);
}
var SQLITE_VALUE_OPTIONS = new Set(["init", "cmd", "separator", "newline", "nullvalue", "mmap", "heap", "maxsize", "vfs", "escape", "nonce"]);
var SQLITE_TWO_VALUE_OPTIONS = new Set(["lookaside", "pagecache"]);
var SQLITE_FLAGS = new Set(["append", "ascii", "bail", "batch", "box", "column", "csv", "deserialize", "echo", "header", "noheader", "help", "html", "interactive", "json", "line", "list", "markdown", "memtrace", "nofollow", "pcachetrace", "quote", "readonly", "safe", "stats", "table", "tabs", "unsafe-testing", "utf8", "version", "zip"]);
function sqlitePositionals(args) {
  let n = 0;
  for (let i = 0;i < args.length; i++) {
    const a = args[i];
    if (a === "--")
      return n + args.length - i - 1;
    const option = a.replace(/^--?/, "");
    if (!a.startsWith("-"))
      n++;
    else if (SQLITE_VALUE_OPTIONS.has(option))
      i++;
    else if (SQLITE_TWO_VALUE_OPTIONS.has(option))
      i += 2;
    else if (!SQLITE_FLAGS.has(option))
      return 0;
  }
  return n;
}
function withOptionValue(a) {
  if (/^-[A-Za-z0-9?]./.test(a) && !a.startsWith("--")) {
    const out = [a, a.slice(2)];
    const run = a.slice(1).match(/^[A-Za-z0-9?]+/)[0];
    for (const letter of "ceq") {
      const at = run.indexOf(letter);
      if (at > 0)
        out.push(a.slice(at + 2));
    }
    return out;
  }
  if (a.startsWith("--") && a.includes("="))
    return [a, a.slice(a.indexOf("=") + 1)];
  return [a];
}
function sqlAsRun(client, text) {
  if (client === "snow" && /\S\/\*|->>/.test(text))
    return snowStatementLines(text)[0];
  if (client === "mysql" && /--[^\s\x00-\x1f]/.test(text))
    return text.replace(/-(?=-[^\s\x00-\x1f])/g, "- ");
  return null;
}
function sqlInputOf(cmd) {
  const client = cmd.name === "snow" ? "snow" : cmd.name;
  const args = client === "snow" ? cmd.args.slice(1) : cmd.args;
  const fileOptions = SQL_FILE_OPTIONS[client] ?? [];
  const preludeOptions = SQL_PRELUDE_OPTIONS[client] ?? [];
  const preludes = [];
  const textOptions = SQL_TEXT_OPTIONS[client] ?? [];
  const texts = [...cmd.stdinTexts ?? []];
  const fileValue = (i) => fileOptions.includes(cmd.args[i - 1] ?? "") || fileOptions.some((o) => cmd.args[i].startsWith(o) && cmd.args[i] !== o);
  let expanded = [];
  const argCounts = new Map;
  const asArgument = (t) => argCounts.set(t, (argCounts.get(t) ?? 0) + 1);
  for (const view of cmd.expandAs === undefined ? [cmd] : cmd.expandAs ?? []) {
    const stdin = expandWords(view.stdinExpanded ?? [], view);
    const words = expandWords(argumentWords(view).filter((_, i) => !fileValue(i)), view);
    if (stdin === null || words === null) {
      expanded = null;
      break;
    }
    expanded.push(...stdin, ...words);
    for (const w of words)
      for (const t of withOptionValue(w))
        asArgument(t);
  }
  if (cmd.expandAs === null)
    expanded = null;
  let traceOver = expanded === null;
  for (const e of expanded ?? [])
    texts.push(...withOptionValue(e));
  const files = [...cmd.stdinFiles ?? []];
  let sqlInArgs = false;
  let readsStdin = Boolean(cmd.stdinTexts?.length) || files.length > 0;
  const attaches = !SINGLE_DASH_CLIENTS.has(client);
  for (let i = 0;i < args.length; i++) {
    const a = args[i];
    for (const t of withOptionValue(a)) {
      texts.push(t);
      asArgument(t);
    }
    for (const o of fileOptions) {
      const v = optionValueAt(args, i, o, attaches);
      if (v !== undefined)
        files.push(v);
      const at = /^-[a-z]$/i.test(o) && !a.startsWith(o) && clusterValueOption(client, a) === o[1] ? a.indexOf(o[1], 1) : -1;
      if (at > 0) {
        const value = a.slice(at + 1) || args[i + 1];
        if (value !== undefined)
          files.push(value);
      }
    }
    for (const o of preludeOptions) {
      const v = optionValueAt(args, i, o, attaches);
      if (v !== undefined)
        preludes.push(v);
    }
    for (const o of textOptions) {
      if (optionValueAt(args, i, o, attaches) !== undefined)
        sqlInArgs = true;
      if (/^-[a-z]$/i.test(o) && clusterValueOption(client, a) === o[1])
        sqlInArgs = true;
    }
  }
  const templating = client === "snow" ? snowTemplating(cmd) : [];
  const snowNone = client === "snow" && !templating.some((t) => t === "JINJA" || t === "ALL") && (({ legacy, standard }) => !legacy && !standard)(snowTemplateSyntaxes(cmd));
  let templatedInclude = null;
  const follow = (text, includingFile) => {
    if (client === "snow" && !snowNone) {
      const start = [text, ...snowStatementLines(text)].flatMap((form) => form.split(`
`)).map((line) => line.trim().split(/\s+/)[0]).find((word) => SNOW_TEMPLATE_MARK.test(word));
      if (start !== undefined)
        templatedInclude ??= start;
    }
    for (const path of sqlIncludes(text, includingFile, client === "snow")) {
      if (client === "snow" && !snowNone && SNOW_TEMPLATE_MARK.test(path))
        templatedInclude ??= path;
      else
        pending.push(path);
    }
  };
  if (client === "snow" && snowReadsStdin(args))
    readsStdin = true;
  if (client === "psql" || client === "mysql" || client === "snow" || client === "duckdb" && sqlInArgs) {
    if (!sqlInArgs && files.length === 0)
      readsStdin = true;
  } else if (!((client === "sqlite3" || client === "sqlite") && sqlitePositionals(args) >= 2)) {
    readsStdin = true;
  }
  const namesStdin = (f) => {
    const paths = f === "-" ? null : sqlPathCandidates(f, cmd);
    return !!paths?.length && paths.every((p) => STDIN_PATH.test(fdLinkTarget(p)));
  };
  const fileReadsStdin = files.some((f) => f === "-" || namesStdin(f));
  if (fileReadsStdin)
    readsStdin = true;
  const catFiles = [];
  const isThere = (f) => !!sqlPathCandidates(f, cmd)?.some((path) => existsSync2(path));
  const catReads = (f) => catFiles.includes(f) && catFiles.some((o) => basename2(o) === basename2(f) && isThere(o));
  if (readsStdin && (fileReadsStdin || !files.length) && !cmd.stdinTexts?.length) {
    const piped = flattenInput(cmd.pipedInput ?? (cmd.pos === undefined ? undefined : cmd.script?.pipedInto.get(cmd.pos)), cmd.script);
    if (piped.over || !spendTrace(cmd.script, textSize(piped.texts) + piped.catFiles.length))
      traceOver = true;
    else {
      texts.push(...piped.texts);
      files.push(...piped.catFiles);
      catFiles.push(...piped.catFiles);
    }
  }
  if (client === "psql")
    files.push(...optionValuesAt(client, args, ["--file"]).map((v) => args[v.at].slice(v.skip)).filter((f) => f !== "-" && !files.includes(f)));
  let unreadable = traceOver ? "its piped input" : null;
  const commandFiles = new Set(files);
  const pending = [...preludes, ...files];
  for (const t of [...texts])
    follow(t, null);
  const seen = new Set;
  while (pending.length && seen.size < SQL_FILES_MAX) {
    const f = pending.shift();
    if (seen.has(f))
      continue;
    seen.add(f);
    if (f === "/dev/null" || commandFiles.has(f) && namesStdin(f))
      continue;
    const candidates = sqlPathCandidates(f, cmd);
    if (candidates === null)
      unreadable ??= `${f}, ${SQL_PATH_UNPROVEN}`;
    const writes = writesTo(f, cmd);
    if (writes === null) {
      unreadable ??= f;
      continue;
    }
    const named = /[$`]/.test(f) || commandFiles.has(f) && cmd.name === "snow" || cmd.name === "psql" && f !== "-" && !catReads(f);
    if (candidates && !writes.length && named && !isThere(f)) {
      unreadable ??= `${f}, ${SQL_PATH_MISSING}`;
    }
    if ((cmd.name === "snow" || cmd.name === "psql") && replacedBefore(f, cmd))
      unreadable ??= `${f}, ${SQL_PATH_REPLACED}`;
    for (const written of writes.map((w) => flattenInput(w, cmd.script))) {
      if (written.over || !spendTrace(cmd.script, textSize(written.texts) + written.catFiles.length)) {
        unreadable ??= f;
        break;
      }
      for (const t of written.texts) {
        texts.push(t);
        follow(t, null);
      }
      pending.push(...written.catFiles);
    }
    for (const { path, content } of readSqlFiles(f, cmd)) {
      if (content === "too-large") {
        unreadable ??= f;
        continue;
      }
      if (content === "not-a-file") {
        unreadable ??= `${f}, ${SQL_PATH_NOT_FILE}`;
        continue;
      }
      if (!spendTrace(cmd.script, content.length)) {
        unreadable ??= f;
        continue;
      }
      texts.push(content);
      follow(content, path);
    }
  }
  const movedDir = cmd.name === "psql" ? texts.some((t) => PSQL_CD.test(t)) : client === "sqlite3" || client === "sqlite" || client === "duckdb" ? texts.some((t) => SQLITE_CD.test(t)) : false;
  if (movedDir && texts.some((t) => sqlIncludes(t, null).some((f) => !f.startsWith("/")))) {
    unreadable ??= "a relative include after the client changed its own directory";
  }
  const unclearInclude = client === "snow" ? texts.map((t) => snowIncludes(t).unclear).find((u) => u !== null) : undefined;
  if (unclearInclude)
    unreadable ??= `${unclearInclude}, an include path the guard can't read as snow does`;
  if (pending.length)
    unreadable ??= pending[0];
  texts.push(...texts.map((t) => sqlAsRun(client, t)).filter((t) => t !== null));
  return { texts, unreadable, argCounts, templatedInclude };
}
var sqlInputs = new WeakMap;
function sqlInputFor(cmd) {
  let input = sqlInputs.get(cmd);
  if (!input)
    sqlInputs.set(cmd, input = sqlInputOf(cmd));
  return input;
}
var checkProg = (via, shell) => ({ via, mode: "check", shells: [shell] });
var blockProg = (via, server = false) => ({ via, mode: "block", shells: [], server });
var PSQL_CD = /\\cd(?=[\s\\]|$)/;
var SQLITE_CD = /^[ \t]*\.cd\b/m;
var PSQL_PROGRAM_COMMAND = /\\(!|o|out|g|gx|w|write|setenv|e|edit|ef|ev)(?=[\s\\]|$)/g;
var PSQL_PIPING_COMMANDS = new Set(["o", "out", "g", "gx", "w", "write"]);
var PSQL_BACKSLASH_COMMAND = /\\[^\s\\]/;
var PSQL_VARIABLE = /:['"]?[\w\u0080-\uffff]/;
var MYSQL_SHELL_ESCAPE = /\\![^\n]*/g;
var MYSQL_SYSTEM = /(?:^|;)[ \t]*system\b[ \t]*([^\n]*)/gim;
var MYSQL_PROGRAM_COMMAND = /\\[Pe](?=\s|$)|(?:^|;)[ \t]*(?:pager|edit)\b/im;
var SQLITE_DOT_COMMAND = /^[ \t]*\.([A-Za-z_]+)([^\n]*)$/gm;
var SQLITE_EDIT_FUNCTION = /\bedit\s*\(/i;
var SQL_GAP = String.raw`(?:\s|/\*[\s\S]*?\*/|--[^\n]*\n)+`;
var COPY_PROGRAM = new RegExp(String.raw`\b(?:TO|FROM)${SQL_GAP}PROGRAM\b(${SQL_GAP}'((?:[^']|'')*)')?`, "gi");
var isPrefixOf = (name, full) => name.length > 0 && full.startsWith(name);
function sqliteDotPrograms(text, argument) {
  const out = [];
  const whole = argument ? /^\s*\.([A-Za-z_]+)([\s\S]*)$/.exec(text) : null;
  for (const m of whole ? [whole] : text.matchAll(SQLITE_DOT_COMMAND)) {
    const [name, rest] = [m[1], m[2].replace(/\s+/g, " ")];
    const via = `.${name}`;
    if (name.startsWith("s") && (isPrefixOf(name, "shell") || isPrefixOf(name, "system"))) {
      out.push(/['"\\]/.test(rest) || !rest.trim() ? blockProg(via) : checkProg(via, rest.trim()));
    } else if ((isPrefixOf(name, "output") || isPrefixOf(name, "once")) && rest.includes("|") || name === "excel" || name === "www" || isPrefixOf(name, "load") || (isPrefixOf(name, "import") || name.length >= 3 && isPrefixOf(name, "read")) && rest.includes("|")) {
      out.push(blockProg(via));
    }
  }
  if (SQLITE_EDIT_FUNCTION.test(text))
    out.push(blockProg("edit()"));
  return out;
}
function psqlPrograms(text, argument) {
  const out = [];
  if (argument && !text.startsWith("\\"))
    return out;
  for (const unit of psqlSlashUnits(text, argument)) {
    for (const m of unit.matchAll(PSQL_PROGRAM_COMMAND)) {
      const name = m[1];
      const rest = unit.slice((m.index ?? 0) + m[0].length);
      if (name === "!")
        out.push(rest.trim() ? checkProg("\\!", rest.trim()) : blockProg("\\!"));
      else if (!PSQL_PIPING_COMMANDS.has(name))
        out.push(blockProg(`\\${name}`));
      else if (rest.includes("|") || PSQL_VARIABLE.test(rest))
        out.push(blockProg(`\\${name} |`));
    }
    const slash = unit.search(PSQL_BACKSLASH_COMMAND);
    if (slash < 0)
      continue;
    const spans = unit.slice(slash).split("`");
    for (let i = 1;i < spans.length; i += 2) {
      out.push(i === spans.length - 1 || PSQL_VARIABLE.test(spans[i]) ? blockProg("backquote") : checkProg("backquote", spans[i]));
    }
  }
  return out;
}
function mysqlPrograms(text, args) {
  const out = [];
  for (const m of text.matchAll(MYSQL_SHELL_ESCAPE)) {
    const space = m[0].search(/[ \t]/);
    const shell = space < 0 ? "" : m[0].slice(space).trim();
    out.push(shell ? checkProg("\\!", shell) : blockProg("\\!"));
  }
  for (const m of text.matchAll(MYSQL_SYSTEM))
    out.push(m[1].trim() ? checkProg("system", m[1].trim()) : blockProg("system"));
  if (MYSQL_PROGRAM_COMMAND.test(text) || args.some((a) => /^--pager(?:=|$)/.test(a)))
    out.push(blockProg("pager or editor"));
  return out;
}
var PSQL_BARE_VAR = /(?<!:):([A-Za-z0-9_\u0080-\uffff]+)/g;
function psqlSlashUnits(text, argument) {
  return argument ? text.startsWith("\\") ? [text] : [] : text.split(`
`);
}
var PSQL_SERVER_VARIABLES = new Set(["LAST_ERROR_MESSAGE", "LAST_ERROR_SQLSTATE", "SQLSTATE", "SERVER_VERSION_NAME", "DBNAME", "USER", "HOST", "PORT", "ENCODING"]);
var PSQL_VALUE_REF = /:['"]?([A-Za-z0-9_\u0080-\uffff]+)/g;
var PSQL_SET_CLUSTER = /^-[aAbeEHlnqsSwWxXz?01]*v([\s\S]*)$/;
function psqlArgAssignments(args) {
  const out = [];
  args.forEach((a, i) => {
    const long = /^--([a-z-]+)(=([\s\S]*))?$/.exec(a);
    if (long) {
      const name = long[1];
      if (name.length >= 2 && ("set".startsWith(name) || "variable".startsWith(name)))
        out.push(long[2] ? long[3] : args[i + 1] ?? "");
      return;
    }
    const short = PSQL_SET_CLUSTER.exec(a);
    if (short)
      out.push(short[1] || (args[i + 1] ?? ""));
  });
  return out;
}
function psqlVariableProgram(input, args) {
  const refs = new Set([...input.texts].filter((t) => readsAsInput(input, t)).flatMap((t) => [...t.matchAll(PSQL_BARE_VAR)].map((m) => m[1])));
  if (!refs.size)
    return false;
  const values = new Map;
  const unknown = new Set(PSQL_SERVER_VARIABLES);
  const prefixes = [];
  const define = (name, value) => values.set(name, [...values.get(name) ?? [], value]);
  for (const value of psqlArgAssignments(args)) {
    const eq = value.indexOf("=");
    if (eq > 0)
      define(value.slice(0, eq), value.slice(eq + 1));
  }
  for (const unit of input.texts.flatMap((t) => readingsOf(input, t).flatMap((argument) => psqlSlashUnits(t, argument)))) {
    for (const m of unit.matchAll(/\\set[ \t]+(['"]?)([^\s'"\\]+)\1([^\n]*)/g))
      define(m[2], m[3]);
    for (const m of unit.matchAll(/\\gset(?:[ \t]+([^\s\\]+))?/g))
      prefixes.push(/^(['"]?)([A-Za-z0-9_\u0080-\uffff]*)\1$/.exec(m[1] ?? "")?.[2] ?? "");
    for (const m of unit.matchAll(/\\getenv[ \t]+(['"]?)([^\s'"\\]+)/g))
      unknown.add(m[2]);
    for (const m of unit.matchAll(/\\prompt\b([^\n]*)/g))
      for (const w of m[1].match(/[^\s'"\\]+/g) ?? [])
        unknown.add(w);
  }
  const carries = new Set;
  const carriesBackslash = (name) => unknown.has(name) || carries.has(name) || prefixes.some((p) => name.startsWith(p));
  for (let grew = true;grew; ) {
    grew = false;
    for (const [name, vs] of values) {
      if (carries.has(name))
        continue;
      if (vs.some((v) => /[\\`]/.test(v) || [...v.matchAll(PSQL_VALUE_REF)].some((r) => carriesBackslash(r[1])))) {
        carries.add(name);
        grew = true;
      }
    }
  }
  return [...refs].some(carriesBackslash);
}
function readingsOf(input, text) {
  const asArgument = input.argCounts?.get(text) ?? 0;
  if (asArgument === 0)
    return [false];
  return input.texts.filter((t) => t === text).length > asArgument ? [true, false] : [true];
}
var readsAsInput = (input, text) => readingsOf(input, text).includes(false);
var clientRuns = new WeakMap;
function clientRunsOf(cmd) {
  const cached = clientRuns.get(cmd);
  if (cached)
    return cached;
  const runs = { programs: [], movesDir: false, relativeInclude: false };
  if (SQL_CLIS[cmd.name]) {
    const input = sqlInputFor(cmd);
    if (cmd.name === "psql" && psqlVariableProgram(input, cmd.args)) {
      runs.programs.push(blockProg(":variable"));
    }
    for (const text of new Set(input.texts)) {
      for (const argument of readingsOf(input, text)) {
        if (cmd.name === "psql")
          runs.programs.push(...psqlPrograms(text, argument));
        else if (cmd.name === "mysql")
          runs.programs.push(...mysqlPrograms(text, cmd.args));
        else
          runs.programs.push(...sqliteDotPrograms(text, argument));
      }
      if (cmd.name === "psql" && PSQL_CD.test(text) || cmd.name !== "psql" && cmd.name !== "mysql" && SQLITE_CD.test(text))
        runs.movesDir = true;
      if (/\bCOPY\b/i.test(text)) {
        for (const m of text.matchAll(COPY_PROGRAM)) {
          const lineStart = text.lastIndexOf(`
`, m.index ?? 0) + 1;
          const client = copyIsClientSide(text.slice(lineStart, m.index));
          const via = client ? "\\copy \u2026 PROGRAM" : "COPY \u2026 PROGRAM";
          if (!client || m[1] === undefined)
            runs.programs.push(blockProg(via, !client));
          else
            runs.programs.push(checkProg(via, m[2].replace(/''/g, "'")));
        }
      }
    }
  }
  if (SQL_CLIS[cmd.name])
    runs.relativeInclude = sqlInputFor(cmd).texts.some((t) => sqlIncludes(t, null, cmd.name === "snow").some((f) => !f.startsWith("/")));
  clientRuns.set(cmd, runs);
  return runs;
}
function copyIsClientSide(before) {
  return /^\s*\\copy\b/i.test(before) && (before.match(/copy/gi)?.length ?? 0) === 1;
}
var CLIENT_SHELL_DEPTH_MAX = 4;
var clientShellDepth = 0;
var clientShellVerdicts = null;
function clientShellVerdict(text, dir) {
  if (clientShellDepth >= CLIENT_SHELL_DEPTH_MAX) {
    return { action: "block", reason: "It nests SQL clients running shell commands too deeply for the guard to read. Run the command directly." };
  }
  const key = `${clientShellDepth}\x00${dir ?? ""}\x00${text}`;
  const cached = clientShellVerdicts?.get(key);
  if (cached)
    return cached;
  clientShellDepth++;
  try {
    const at = dir === undefined ? {} : { cwd: dir };
    const blocked = evaluateBashCommand(text, { ...at, skipGate: true });
    const verdict = blocked.action === "block" ? blocked : evaluateBashCommand(text, at);
    clientShellVerdicts?.set(key, verdict);
    return verdict;
  } finally {
    clientShellDepth--;
  }
}
function shellDirectories(cmd) {
  if (!cmd.script || cmd.chdir === EACH_MATCH_DIR || cmd.chdir === EACH_SUBMODULE_DIR)
    return null;
  if (cmd.pos === undefined && cmd.script.cds.some((step) => step.pos < 0))
    return null;
  return sqlPathCandidates(".", cmd);
}
var CLIENT_PROGRAM_GATE = "runs a client program that needs approval";
function clientProgramVerdict(cmd) {
  let gate;
  const runs = clientRunsOf(cmd);
  if (runs.movesDir && runs.relativeInclude) {
    return { block: `${cmd.name} reads a file by a relative path after the client changed its own directory (cd/.cd), so the guard can't tell what that file runs. Run the command from a shell instead.` };
  }
  for (const program of runs.programs) {
    if (program.mode === "block") {
      if (program.server)
        return { block: `${cmd.name}: ${program.via} runs a shell command on the database server, which the guard can't read. Run it from a shell instead.` };
      return { block: `${cmd.name}: ${program.via} runs a program the guard can't read (its command comes from a variable, piped input, an editor, or a form the client rebuilds). Run the command from a shell instead.` };
    }
    if (runs.movesDir)
      return { block: `${cmd.name} ${program.via} runs after the client changed its own directory (cd/.cd), so the guard can't tell where it runs. Run the command from a shell instead.` };
    const dirs = shellDirectories(cmd);
    if (dirs === null)
      return { block: `${cmd.name} ${program.via} runs after a directory change the guard can't resolve, so it can't tell where the command runs. Run the command from a shell instead.` };
    for (const shell of program.shells) {
      for (const dir of dirs) {
        const v = clientShellVerdict(shell, dir);
        if (v.action === "block")
          return { block: `${cmd.name} ${program.via} runs a blocked command. ${v.reason}` };
        if (v.action === "gate")
          gate ??= `${cmd.name} ${program.via} ${CLIENT_PROGRAM_GATE}. ${v.reason}`;
      }
    }
  }
  return gate === undefined ? {} : { gate };
}
function clientProgramBlock(cmd) {
  return clientProgramVerdict(cmd).block ?? null;
}
function clientProgramGate(cmd) {
  const v = clientProgramVerdict(cmd);
  return v.block ?? v.gate ?? null;
}
var SQL_PATH_CANDIDATES_MAX = 8;
var SQL_PATH_STEPS_MAX = 64;
var PIPE_NESTING_MAX = 64;
function readSqlFiles(file, cmd) {
  if (!file || file === "-")
    return [];
  const out = [];
  for (const path of sqlPathCandidates(file, cmd) ?? []) {
    if (path === "/dev/null")
      continue;
    if (FD_PATH.test(fdLinkTarget(path))) {
      out.push({ path, content: "not-a-file" });
      continue;
    }
    try {
      const st = statSync3(path);
      if (st.isDirectory())
        continue;
      if (!st.isFile()) {
        out.push({ path, content: "not-a-file" });
        continue;
      }
      out.push({ path, content: st.size > SQL_FILE_MAX_BYTES ? "too-large" : readFileSync3(path, "utf-8") });
    } catch {
      continue;
    }
  }
  return out;
}
function provableWord(text, cmd, pos) {
  if (!/[$`]/.test(text))
    return /[*?[{]/.test(text) || text.startsWith("~") ? null : text;
  const script = cmd.script;
  if (!script || pos < 0)
    return null;
  const key = `${pos}\x00${text}`;
  script.words ??= new Map;
  if (script.words.has(key))
    return script.words.get(key);
  script.wordBudget ??= SQL_WORD_BUDGET;
  let value = null;
  if (script.wordBudget > 0) {
    script.wordBudget--;
    script.view ??= viewShell(script.command);
    const r = evalWord(text, script.view, pos);
    value = r.unresolved.length || /[$`*?[{]/.test(r.value) ? null : r.value;
  }
  script.words.set(key, value);
  return value;
}
function writesTo(file, reader) {
  if (!file || file === "-")
    return [];
  let readerPaths;
  const out = [];
  const script = reader.script;
  const all = script?.writes ?? [];
  const before = (w) => w.writer.pos === undefined || reader.pos === undefined || w.writer.pos < reader.pos;
  if (all.length > SQL_PATH_STEPS_MAX && script) {
    if (!script.writesByTarget) {
      script.writesByTarget = new Map;
      for (const w of all) {
        const key = samePath(w.target);
        const list = script.writesByTarget.get(key);
        if (list)
          list.push(w);
        else
          script.writesByTarget.set(key, [w]);
      }
    }
    const prior = (script.writesByTarget.get(samePath(file)) ?? []).filter(before);
    return prior.length > SQL_PATH_STEPS_MAX ? null : prior.map((w) => w.input);
  }
  for (const w of all) {
    if (!before(w))
      continue;
    if (samePath(w.target) === samePath(file)) {
      out.push(w.input);
      continue;
    }
    readerPaths ??= new Set(sqlPathCandidates(file, reader) ?? []);
    if ((sqlPathCandidates(w.target, w.writer) ?? []).some((p) => readerPaths.has(p)))
      out.push(w.input);
  }
  return out;
}
function replacedBefore(file, reader) {
  const all = reader.script?.replaced ?? [];
  const paths = all.length > SQL_PATH_STEPS_MAX ? null : sqlPathCandidates(file, reader);
  return all.some((w) => {
    if (w.writer.pos !== undefined && reader.pos !== undefined && w.writer.pos >= reader.pos)
      return false;
    const targets = paths && sqlPathCandidates(w.target, w.writer);
    if (!paths || !targets)
      return samePath(w.target) === samePath(file);
    return targets.some((t) => paths.some((p) => p === t || w.below !== undefined && p.startsWith(t.replace(/\/?$/, "/")) && p.endsWith(w.below)));
  });
}
var metaSkeletons = new Map;
function metaSkeleton(sql) {
  let skeleton = metaSkeletons.get(sql);
  if (skeleton === undefined) {
    if (metaSkeletons.size > 64)
      metaSkeletons.clear();
    const blanked = sqlSkeleton(sql, false, true).skeleton;
    const kept = [];
    for (let i = 0;i < blanked.length; i++)
      kept.push(sql[i] === `
` ? `
` : blanked[i]);
    metaSkeletons.set(sql, skeleton = kept.join(""));
  }
  return skeleton;
}
var SQL_PATH_UNPROVEN = "a path the command line doesn't prove";
var SQL_PATH_MISSING = "a file that isn't there yet";
var SQL_PATH_REPLACED = "a file another program on the line writes first";
var SQL_PATH_NOT_FILE = "a device, pipe or socket, not a file";
var STDIN_PATH = /^\/(?:dev\/stdin|dev\/fd\/0|proc\/(?:self|thread-self)\/fd\/0)$/;
var FD_PATH = /^\/(?:dev\/(?:stdin|stdout|stderr|fd\/\d+)|proc\/(?:self|thread-self|\d+)(?:\/task\/\d+)?\/fd\/\d+)$/;
var FD_LINK_HOPS = 16;
function fdLinkTarget(path) {
  let p = pathNormalize(path);
  for (let hop = 0;hop < FD_LINK_HOPS && !FD_PATH.test(p); hop++) {
    try {
      if (!lstatSync2(p).isSymbolicLink())
        break;
      p = pathNormalize(pathResolve2(dirname4(p), readlinkSync2(p)));
    } catch {
      break;
    }
  }
  return p;
}
function sqlPathCandidates(file, cmd) {
  const script = cmd.script;
  if (!script || cmd.pos === undefined)
    return resolvePathCandidates(file, cmd);
  const key = `${cmd.pos}\x00${cmd.chdir ?? ""}\x00${file}`;
  script.paths ??= new Map;
  if (!script.paths.has(key))
    script.paths.set(key, resolvePathCandidates(file, cmd));
  return script.paths.get(key);
}
function resolvePathCandidates(file, cmd) {
  const script = cmd.script;
  const provable = (text, pos) => provableWord(text, cmd, pos);
  const target = provable(file, cmd.pos ?? -1);
  if (target === null)
    return null;
  if (target.startsWith("/"))
    return [target];
  if ((script?.cds.length ?? 0) > SQL_PATH_STEPS_MAX)
    return null;
  let dirs = [script?.cwd ?? currentWorkingDir()];
  const here = cmd.pos === undefined ? undefined : script?.links.get(cmd.pos);
  for (const step of script?.cds ?? []) {
    if (step.pos < 0)
      continue;
    if (cmd.pos !== undefined && step.pos >= cmd.pos)
      continue;
    const next = step.target !== undefined ? provable(step.target, step.pos) : null;
    if (next === null)
      return null;
    const moved = dirs.map((d) => next.startsWith("/") ? next : join4(d, next));
    const link = script?.links.get(step.pos);
    const implied = !!link && !!here && link.chain === here.chain && link.index < here.index && here.operators.slice(link.index, here.index).every((op) => op === "&&");
    dirs = implied ? moved : [...new Set([...dirs, ...moved])];
    if (dirs.length > SQL_PATH_CANDIDATES_MAX)
      return null;
  }
  if (cmd.chdir !== undefined) {
    const chdir = provable(cmd.chdir, cmd.pos ?? -1);
    if (chdir === null)
      return null;
    dirs = dirs.map((d) => chdir.startsWith("/") ? chdir : join4(d, chdir));
  }
  return dirs.map((d) => join4(d, target));
}
var PLATFORM_DESTRUCTIVE = {
  render: new Set(["delete", "down", "destroy"]),
  railway: new Set(["delete", "down", "destroy", "remove"]),
  fly: new Set(["delete", "destroy"]),
  flyctl: new Set(["delete", "destroy"]),
  doctl: new Set(["delete", "destroy"])
};
var LOG_FLAGS = {
  "--direction": "value",
  "--end": "value",
  "--host": "value",
  "--instance": "value",
  "--level": "value",
  "--limit": "value",
  "--method": "value",
  "--path": "value",
  "--resources": "value",
  "--start": "value",
  "--status-code": "value",
  "--tail": "switch",
  "--task-id": "value",
  "--task-run-id": "value",
  "--text": "value",
  "--type": "value"
};
var SERVICE_LIST_FLAGS = { "--environment-ids": "value", "--include-previews": "switch" };
var DATASTORE_LIST_FLAGS = { "--environment": "value", "--project": "value" };
var DATASTORE_GET_FLAGS = { ...DATASTORE_LIST_FLAGS, "--include-sensitive-connection-info": "switch" };
var LOCAL_WORKFLOW_FLAGS = { "--local": "switch", "--port": "value" };
var read = (flags = {}) => ({ kind: "read", flags });
var menu = (flags = {}) => ({ kind: "menu", flags });
var proof = (flags = {}) => ({ kind: "proof", flags });
var RENDER_COMMANDS = new Map([
  ["logs", read(LOG_FLAGS)],
  ["whoami", read()],
  ["workspaces", read()],
  ["workspace", read()],
  ["workspace set", read()],
  ["help", read()],
  ["docs", read()],
  ["login", read()],
  ["logout", read()],
  ["skills", read()],
  ["skills list", read({ "--scope": "value" })],
  ["projects", menu()],
  ["environments", menu()],
  ["services", menu(SERVICE_LIST_FLAGS)],
  ["services list", menu(SERVICE_LIST_FLAGS)],
  ["services instances", read()],
  ["deploys", menu()],
  ["deploys list", menu()],
  ["jobs", menu()],
  ["jobs list", menu()],
  ["postgres", menu()],
  ["postgres list", read(DATASTORE_LIST_FLAGS)],
  ["postgres get", read(DATASTORE_GET_FLAGS)],
  ["keyvalues", menu()],
  ["keyvalues list", read(DATASTORE_LIST_FLAGS)],
  ["keyvalues get", read(DATASTORE_GET_FLAGS)],
  ["workflows", menu()],
  ["workflows list", menu()],
  ["workflows tasks", menu()],
  ["workflows tasks list", menu(LOCAL_WORKFLOW_FLAGS)],
  ["workflows tasks runs", menu()],
  ["workflows tasks runs list", read({ ...LOCAL_WORKFLOW_FLAGS, "--task": "value" })],
  ["workflows tasks runs show", read(LOCAL_WORKFLOW_FLAGS)],
  ["workflows versions", menu()],
  ["workflows versions list", menu()],
  ["blueprints", read()],
  ["blueprints validate", read({ "--workspace": "value" })],
  ["services update", proof({ "--auto-deploy": "switch" })],
  ["restart", proof()],
  ["deploys create", proof({ "--clear-cache": "switch", "--commit": "value", "--image": "value", "--wait": "switch" })],
  ["deploys cancel", proof()],
  ["jobs create", proof({ "--plan-id": "value", "--start-command": "value" })],
  ["jobs cancel", proof()],
  ["services delete", proof()],
  ["postgres delete", proof()],
  ["postgres suspend", proof()],
  ["postgres resume", proof()],
  ["keyvalues delete", proof()],
  ["keyvalues suspend", proof()],
  ["keyvalues resume", proof()]
]);
var RENDER_OPEN_READS = new Set(["logs", "whoami", "workspaces", "workspace", "projects", "environments", "help", "docs", "login", "logout", "skills"]);
var RENDER_ALIASES = new Map([["pg", "postgres"], ["kv", "keyvalues"], ["keyvalue", "keyvalues"], ["service", "services"]]);
var RENDER_SHORT = new Map([["o", "--output"], ["r", "--resources"], ["e", "--environment-ids"], ["w", "--workspace"]]);
var RENDER_GLOBAL = { "--output": "value", "--confirm": "switch" };
var RENDER_PLAIN_OUTPUT = new Set(["json", "yaml", "text"]);
var RENDER_EXPANDS = /[[\]*?{}$`~]/;
var RENDER_RESOURCE_ID_RE = /^[a-z]{3}-[a-z0-9]{20}(?:-[a-z])?$/;
var RENDER_CHANGE_REASON = "Production change on Render";
var RENDER_DEV_HOLD = "Held on dev Render resource";
var RENDER_READ_HOLD = "Render read held";
var RENDER_DATASTORE_DELETE = /^(?:postgres|keyvalues) delete$/;
var RENDER_NOT_LEAF = new Set(["services list"]);
var RENDER_CLI_VERSION = "2.28.0";
var RENDER_CLI_TREE = new Set([
  "blueprints",
  "blueprints validate",
  "completion",
  "completion bash",
  "completion fish",
  "completion powershell",
  "completion zsh",
  "deploys",
  "deploys cancel",
  "deploys create",
  "deploys list",
  "docs",
  "ea",
  "ea objects",
  "ea objects delete",
  "ea objects get",
  "ea objects list",
  "ea objects put",
  "ea sandboxes",
  "ea sandboxes copy",
  "ea sandboxes create",
  "ea sandboxes exec",
  "ea sandboxes list",
  "ea sandboxes snapshots",
  "ea sandboxes snapshots create",
  "ea sandboxes snapshots delete",
  "ea sandboxes snapshots get",
  "ea sandboxes snapshots list",
  "ea sandboxes stop",
  "ea sandbox-groups",
  "ea sandbox-groups list",
  "environments",
  "help",
  "jobs",
  "jobs cancel",
  "jobs create",
  "jobs list",
  "keyvalues",
  "keyvalues create",
  "keyvalues delete",
  "keyvalues get",
  "keyvalues list",
  "keyvalues resume",
  "keyvalues suspend",
  "keyvalues update",
  "kv-cli",
  "login",
  "logout",
  "logs",
  "pgcli",
  "postgres",
  "postgres create",
  "postgres delete",
  "postgres get",
  "postgres list",
  "postgres resume",
  "postgres suspend",
  "postgres update",
  "projects",
  "psql",
  "restart",
  "services",
  "services create",
  "services delete",
  "services instances",
  "services update",
  "skills",
  "skills install",
  "skills list",
  "skills remove",
  "skills update",
  "ssh",
  "whoami",
  "workflows",
  "workflows cancel",
  "workflows create",
  "workflows dev",
  "workflows init",
  "workflows list",
  "workflows start",
  "workflows tasks",
  "workflows tasks list",
  "workflows tasks runs",
  "workflows tasks runs cancel",
  "workflows tasks runs list",
  "workflows tasks runs show",
  "workflows tasks runs start",
  "workflows versions",
  "workflows versions list",
  "workflows versions release",
  "workspace",
  "workspace current",
  "workspaces",
  "workspace set"
]);
var RENDER_KNOWN = new Set([...RENDER_CLI_TREE, ...RENDER_COMMANDS.keys()]);
function renderUnknownCommand(args) {
  const written = [];
  let node = "";
  let flags = RENDER_GLOBAL;
  for (let i = 0;i < args.length; i++) {
    const a = args[i];
    if (a === "--" || RENDER_EXPANDS.test(a))
      return null;
    if (a === "-h" || a === "--help")
      continue;
    if (a.startsWith("-") && a !== "-") {
      const at = a.startsWith("--") ? a.indexOf("=") : -1;
      const flag = a.startsWith("--") ? at < 0 ? a : a.slice(0, at) : RENDER_SHORT.get(a[1]);
      const arity = flag && Object.hasOwn(flags, flag) ? flags[flag] : undefined;
      if (!arity)
        return null;
      if (arity === "value" && (a.startsWith("--") ? at < 0 : a.length === 2)) {
        const value = args[++i];
        if (value === undefined || RENDER_EXPANDS.test(value))
          return null;
      }
      continue;
    }
    let word = node === "" ? RENDER_ALIASES.get(a) ?? a : a === "ls" ? "list" : a;
    if (node === "workflows" && word === "runs")
      word = "tasks runs";
    const next = node === "" ? word : `${node} ${word}`;
    written.push(a);
    if (!RENDER_KNOWN.has(next))
      return written.join(" ");
    node = next;
    if (![...RENDER_KNOWN].some((c) => c.startsWith(`${node} `)))
      return null;
    flags = { ...RENDER_GLOBAL, ...RENDER_COMMANDS.get(node)?.flags };
  }
  return null;
}
function renderLeaf(command) {
  return !RENDER_NOT_LEAF.has(command) && ![...RENDER_KNOWN].some((c) => c.startsWith(`${command} `));
}
function renderUnknownFlag(args) {
  const words = [];
  let command = null;
  let flags = RENDER_GLOBAL;
  for (let i = 0;i < args.length; i++) {
    const a = args[i];
    if (a === "--" || RENDER_EXPANDS.test(a))
      return null;
    if (a === "-h" || a === "--help")
      continue;
    if (!a.startsWith("-") || a === "-") {
      words.push(command === null ? RENDER_ALIASES.get(a) ?? a : a);
      continue;
    }
    const at = a.startsWith("--") ? a.indexOf("=") : -1;
    const flag = a.startsWith("--") ? at < 0 ? a : a.slice(0, at) : RENDER_SHORT.get(a[1]) ?? a.slice(0, 2);
    if (flag === "--help" || flag === "-h")
      return null;
    if (command === null && !(flag in RENDER_GLOBAL)) {
      command = renderCommandOf([...words]);
      if (command === null)
        return null;
      flags = { ...RENDER_GLOBAL, ...RENDER_COMMANDS.get(command).flags };
    }
    const arity = Object.hasOwn(flags, flag) ? flags[flag] : undefined;
    if (!arity) {
      const kind = command === null ? undefined : RENDER_COMMANDS.get(command).kind;
      return command !== null && kind !== "proof" && renderLeaf(command) ? { command, flag } : null;
    }
    if (arity === "value" && (a.startsWith("--") ? at < 0 : a.length === 2)) {
      const value = args[++i];
      if (value === undefined || RENDER_EXPANDS.test(value))
        return null;
    }
  }
  return null;
}
function renderUnknownFlagFix(found) {
  const known = Object.keys({ ...RENDER_GLOBAL, ...RENDER_COMMANDS.get(found.command).flags });
  const meant = known.find((k) => k === found.flag.replace(/s$/, "") || k === `${found.flag}s`);
  const hint = meant ? ` Did you mean \`${meant}\`?` : "";
  return `\`render ${found.command}\` has no flag \`${found.flag}\` (Render CLI ${RENDER_CLI_VERSION}): the CLI stops with "unknown flag" and runs nothing.${hint} \`render ${found.command} --help\` lists its flags.`;
}
function renderExpansionSafe(command) {
  return RENDER_COMMANDS.get(command).kind !== "proof" && !RENDER_NOT_LEAF.has(command) && ![...RENDER_COMMANDS.keys()].some((c) => c.startsWith(`${command} `));
}
function renderShape(args) {
  const words = [];
  const values = new Map;
  let help = false;
  let flagsFor = RENDER_GLOBAL;
  let command = null;
  let expandedAt = -1;
  let outputAt = -1;
  const resolve = () => {
    if (command !== null)
      return true;
    command = renderCommandOf(words);
    if (command === null)
      return false;
    flagsFor = { ...RENDER_GLOBAL, ...RENDER_COMMANDS.get(command).flags };
    return true;
  };
  for (let i = 0;i < args.length; i++) {
    const a = args[i];
    if (a === "--")
      return null;
    if (RENDER_EXPANDS.test(a)) {
      if (!resolve() || !renderExpansionSafe(command))
        return null;
      expandedAt = i;
      words.push(a);
      continue;
    }
    if (a === "-h" || a === "--help") {
      help = true;
      continue;
    }
    if (!a.startsWith("-") || a === "-") {
      words.push(command === null ? RENDER_ALIASES.get(a) ?? a : a);
      continue;
    }
    const at = a.startsWith("--") ? a.indexOf("=") : -1;
    const flag = a.startsWith("--") ? at < 0 ? a : a.slice(0, at) : RENDER_SHORT.get(a[1]);
    if (!flag)
      return null;
    if (command === null && !(flag in RENDER_GLOBAL) && !resolve())
      return null;
    const arity = Object.hasOwn(flagsFor, flag) ? flagsFor[flag] : undefined;
    if (!arity)
      return null;
    if (arity === "switch") {
      if (!a.startsWith("--") || at >= 0 && !["true", "false"].includes(a.slice(at + 1)))
        return null;
      continue;
    }
    const value = a.startsWith("--") ? at < 0 ? args[++i] : a.slice(at + 1) : a.length > 2 ? a.slice(2).replace(/^=/, "") : args[++i];
    if (value === undefined)
      return null;
    if (RENDER_EXPANDS.test(value)) {
      if (command === null || !renderExpansionSafe(command))
        return null;
      expandedAt = i;
    }
    if (flag === "--output")
      outputAt = i;
    values.set(flag, value);
  }
  if (!resolve())
    return null;
  const found = command;
  return {
    command: found,
    entry: RENDER_COMMANDS.get(found),
    operands: words.slice(found.split(" ").length),
    output: values.get("--output"),
    help,
    expanded: expandedAt >= 0,
    outputAfterExpansion: outputAt > expandedAt
  };
}
function renderCommandOf(words) {
  const path = words.map((w, i) => i > 0 && w === "ls" ? "list" : w);
  if (path[0] === "workflows" && path[1] === "runs")
    path.splice(1, 1, "tasks", "runs");
  for (let n = Math.min(path.length, 4);n > 0; n--) {
    const command = path.slice(0, n).join(" ");
    if (RENDER_COMMANDS.has(command)) {
      words.splice(0, words.length - (path.length - n), ...path.slice(0, n));
      return command;
    }
  }
  return null;
}
function renderHelpOnly(args) {
  const at = args.findIndex((a) => a.startsWith("-"));
  return at > 0 && args.slice(at).every((a) => a === "-h" || a === "--help") && RENDER_KNOWN.has(args.slice(0, at).join(" "));
}
function renderLeadRead(args) {
  const end = args.findIndex((a) => a.startsWith("-") || RENDER_EXPANDS.test(a));
  const words = (end < 0 ? args : args.slice(0, end)).map((a, i) => i === 0 ? RENDER_ALIASES.get(a) ?? a : a);
  const command = renderCommandOf(words);
  if (command === null || RENDER_COMMANDS.get(command).kind === "proof")
    return null;
  if (renderLeaf(command))
    return command;
  if (args.some((a) => RENDER_EXPANDS.test(a)))
    return null;
  const parent = RENDER_NOT_LEAF.has(command) ? command.split(" ")[0] : command;
  const children = new Set([...RENDER_KNOWN].filter((c) => c.startsWith(`${parent} `)).map((c) => c.slice(parent.length + 1).split(" ")[0]));
  return args.some((a) => children.has(a === "ls" ? "list" : a)) && !RENDER_NOT_LEAF.has(command) ? null : command;
}
function renderChangeReason(args) {
  if (args.every((a) => ["-h", "--help", "-v", "--version"].includes(a)) || renderHelpOnly(args))
    return null;
  const shape = renderShape(args);
  if (shape?.help && !shape.expanded)
    return null;
  if (shape && shape.entry.kind !== "proof") {
    const subcommand = !RENDER_OPEN_READS.has(shape.command.split(" ")[0]) && shape.operands.length > 0 && [...RENDER_COMMANDS.keys()].some((c) => c.startsWith(`${shape.command} `));
    if (!subcommand) {
      if (shape.entry.kind === "read" || RENDER_PLAIN_OUTPUT.has(shape.output ?? "") && shape.outputAfterExpansion)
        return null;
      const where = shape.expanded ? ", after the last variable," : "";
      return `${RENDER_READ_HOLD}: render ${shape.command} is a read, but with no plain output it can open an interactive menu that deploys. Add -o json (or yaml/text)${where} to read it without approval.`;
    }
  }
  const lead = shape ? null : renderLeadRead(args);
  if (lead)
    return `${RENDER_READ_HOLD}: render ${lead} is a read, but the guard can't account for every word on the line, so it can't rule out a different command.`;
  const words = shape?.command ?? args.filter((a) => !a.startsWith("-")).slice(0, 3).join(" ");
  return `${RENDER_CHANGE_REASON} (render ${words || args.join(" ")}).`;
}
var valued = (...names) => Object.fromEntries(names.map((n) => [n, true]));
var flags = (...names) => Object.fromEntries(names.map((n) => [n, false]));
var attached = (...names) => Object.fromEntries(names.map((n) => [n, "attached"]));
function parseOptions(args, table, stopAtOperand = false) {
  const parsed = { options: [], optionNames: [], operands: [], operandAt: [], unknown: [] };
  const operand = (i) => {
    parsed.operands.push(args[i]);
    parsed.operandAt.push(i);
  };
  const names = table.getoptLong ? [...Object.keys(table.long), ...Object.keys(table.short)] : Object.keys(table.long);
  const fold = (name) => table.getoptLong && name.length > 1 ? name.toLowerCase() : name;
  const longName = (name) => Object.prototype.hasOwnProperty.call(table.long, name) ? name : table.short[name];
  const lookup = (written) => {
    const key = table.getoptLong ? written.toLowerCase() : written;
    const exact = names.find((n) => fold(n) === key);
    if (exact !== undefined)
      return longName(exact);
    const prefixed = names.filter((n) => fold(n).startsWith(key));
    return prefixed.length === 1 ? longName(prefixed[0]) : undefined;
  };
  for (let i = 0;i < args.length; i++) {
    const a = args[i];
    if (a === "--" || a === "--end-of-options" || stopAtOperand && !(a.length > 1 && a.startsWith("-"))) {
      for (let k = a.startsWith("--") ? i + 1 : i;k < args.length; k++)
        operand(k);
      break;
    }
    if (a.startsWith("--")) {
      const eq = a.indexOf("=");
      const written = a.slice(2, eq < 0 ? undefined : eq);
      parsed.optionNames.push(`--${written}`);
      const name = lookup(written) ?? (table.expand && written.startsWith("expand-") ? lookup(written.slice(7)) : undefined);
      if (name !== undefined) {
        if (eq >= 0)
          parsed.options.push([name, a.slice(eq + 1), i]);
        else if (table.long[name] === true) {
          parsed.options.push([name, args[i + 1], i + 1]);
          i++;
        } else
          parsed.options.push([name, undefined, i]);
      } else if (written.startsWith("no-") && lookup(written.slice(3)) !== undefined) {
        parsed.options.push([`no-${lookup(written.slice(3))}`, undefined, i]);
      } else
        parsed.unknown.push(`--${written}`);
    } else if (a.length > 1 && a.startsWith("-")) {
      let k = 1;
      for (;k < a.length; k++) {
        const name = table.short[a[k]];
        if (name === undefined) {
          parsed.unknown.push(`-${a[k]}`);
          continue;
        }
        const takes = table.long[name];
        if (!takes) {
          parsed.options.push([name, undefined, i]);
          continue;
        }
        if (k + 1 < a.length)
          parsed.options.push([name, a.slice(k + 1), i]);
        else if (takes === true) {
          parsed.options.push([name, args[i + 1], i + 1]);
          i++;
        } else
          parsed.options.push([name, undefined, i]);
        break;
      }
      parsed.optionNames.push(a.slice(0, k + 1));
    } else
      operand(i);
  }
  return parsed;
}
function valueLetters(table) {
  return Object.keys(table.short).filter((letter) => table.long[table.short[letter]] === true).join("");
}
var CURL_OPTIONS = {
  expand: true,
  short: {
    "#": "progress-bar",
    "0": "http1.0",
    "1": "tlsv1",
    "2": "sslv2",
    "3": "sslv3",
    "4": "ipv4",
    "6": "ipv6",
    ":": "next",
    A: "user-agent",
    B: "use-ascii",
    C: "continue-at",
    D: "dump-header",
    E: "cert",
    F: "form",
    G: "get",
    H: "header",
    I: "head",
    J: "remote-header-name",
    K: "config",
    L: "location",
    M: "manual",
    N: "buffer",
    O: "remote-name",
    P: "ftp-port",
    Q: "quote",
    R: "remote-time",
    S: "show-error",
    T: "upload-file",
    U: "proxy-user",
    V: "version",
    X: "request",
    Y: "speed-limit",
    Z: "parallel",
    a: "append",
    b: "cookie",
    c: "cookie-jar",
    d: "data",
    e: "referer",
    f: "fail",
    g: "globoff",
    h: "help",
    i: "show-headers",
    j: "junk-session-cookies",
    k: "insecure",
    l: "list-only",
    m: "max-time",
    n: "netrc",
    o: "output",
    p: "proxytunnel",
    q: "disable",
    r: "range",
    s: "silent",
    t: "telnet-option",
    u: "user",
    v: "verbose",
    w: "write-out",
    x: "proxy",
    y: "speed-time",
    z: "time-cond"
  },
  long: {
    ...valued("abstract-unix-socket", "alt-svc", "aws-sigv4", "cacert", "capath", "cert", "cert-type", "ciphers", "config", "connect-timeout", "connect-to", "continue-at", "cookie", "cookie-jar", "create-file-mode", "crlfile", "curves", "data", "data-ascii", "data-binary", "data-raw", "data-urlencode", "delegation", "dns-interface", "dns-ipv4-addr", "dns-ipv6-addr", "dns-servers", "doh-url", "dump-header", "ech", "egd-file", "engine", "etag-compare", "etag-save", "expect100-timeout", "form", "form-string", "ftp-account", "ftp-alternative-to-user", "ftp-method", "ftp-port", "ftp-ssl-ccc-mode", "happy-eyeballs-timeout-ms", "haproxy-clientip", "header", "help", "hostpubmd5", "hostpubsha256", "hsts", "httpsig-algo", "httpsig-headers", "httpsig-key", "httpsig-keyid", "interface", "ip-tos", "ipfs-gateway", "json", "keepalive-cnt", "keepalive-time", "key", "key-type", "knownhosts", "krb", "krb4", "libcurl", "limit-rate", "local-port", "login-options", "mail-auth", "mail-from", "mail-rcpt", "max-filesize", "max-redirs", "max-time", "netrc-file", "noproxy", "oauth2-bearer", "output", "output-dir", "parallel-max", "parallel-max-host", "pass", "pinnedpubkey", "preproxy", "proto", "proto-default", "proto-redir", "proxy", "proxy-cacert", "proxy-capath", "proxy-cert", "proxy-cert-type", "proxy-ciphers", "proxy-crlfile", "proxy-header", "proxy-key", "proxy-key-type", "proxy-pass", "proxy-pinnedpubkey", "proxy-service-name", "proxy-tls13-ciphers", "proxy-tlsauthtype", "proxy-tlspassword", "proxy-tlsuser", "proxy-user", "proxy1.0", "pubkey", "quote", "random-file", "range", "rate", "referer", "request", "request-target", "resolve", "retry", "retry-delay", "retry-max-time", "sasl-authzid", "service-name", "sigalgs", "socks4", "socks4a", "socks5", "socks5-gssapi-service", "socks5-hostname", "speed-limit", "speed-time", "ssl-sessions", "stderr", "telnet-option", "tftp-blksize", "time-cond", "tls-max", "tls13-ciphers", "tlsauthtype", "tlspassword", "tlsuser", "trace", "trace-ascii", "trace-config", "unix-socket", "upload-file", "upload-flags", "url", "url-query", "user", "user-agent", "variable", "vlan-priority", "write-out"),
    ...flags("alpn", "anyauth", "append", "basic", "buffer", "ca-native", "cert-status", "clobber", "compressed", "compressed-ssh", "create-dirs", "crlf", "digest", "disable", "disable-eprt", "disable-epsv", "disallow-username-in-url", "doh-cert-status", "doh-insecure", "dump-ca-embed", "eprt", "epsv", "fail", "fail-early", "fail-with-body", "false-start", "follow", "form-escape", "ftp-create-dirs", "ftp-pasv", "ftp-pret", "ftp-skip-pasv-ip", "ftp-ssl", "ftp-ssl-ccc", "ftp-ssl-control", "ftp-ssl-reqd", "get", "globoff", "haproxy-protocol", "head", "http0.9", "http1.0", "http1.1", "http2", "http2-prior-knowledge", "http3", "http3-only", "ignore-content-length", "include", "insecure", "ipv4", "ipv6", "junk-session-cookies", "keepalive", "list-only", "location", "location-trusted", "mail-rcpt-allowfails", "manual", "metalink", "mptcp", "negotiate", "netrc", "netrc-optional", "next", "npn", "ntlm", "ntlm-wb", "out-null", "parallel", "parallel-immediate", "path-as-is", "post301", "post302", "post303", "progress-bar", "progress-meter", "proxy-anyauth", "proxy-basic", "proxy-ca-native", "proxy-digest", "proxy-http2", "proxy-http3", "proxy-insecure", "proxy-negotiate", "proxy-ntlm", "proxy-ssl-allow-beast", "proxy-ssl-auto-client-cert", "proxy-tlsv1", "proxytunnel", "raw", "remote-header-name", "remote-name", "remote-name-all", "remote-time", "remove-on-error", "retry-all-errors", "retry-connrefused", "sasl-ir", "sessionid", "show-error", "show-headers", "silent", "skip-existing", "socks5-basic", "socks5-gssapi", "socks5-gssapi-nec", "ssl", "ssl-allow-beast", "ssl-auto-client-cert", "ssl-no-revoke", "ssl-reqd", "ssl-revoke-best-effort", "sslv2", "sslv3", "styled-output", "suppress-connect-headers", "tcp-fastopen", "tcp-nodelay", "test-duphandle", "test-event", "tftp-no-options", "tls-earlydata", "tlsv1", "tlsv1.0", "tlsv1.1", "tlsv1.2", "tlsv1.3", "tr-encoding", "trace-ids", "trace-time", "use-ascii", "verbose", "version", "wdebug", "xattr")
  }
};
var WGET_OPTIONS = {
  short: {
    "4": "inet4-only",
    "6": "inet6-only",
    A: "accept",
    B: "base",
    D: "domains",
    E: "html-extension",
    F: "force-html",
    H: "span-hosts",
    I: "include-directories",
    K: "backup-converted",
    L: "relative",
    N: "timestamping",
    O: "output-document",
    P: "directory-prefix",
    Q: "quota",
    R: "reject",
    S: "server-response",
    T: "timeout",
    U: "user-agent",
    V: "version",
    X: "exclude-directories",
    Y: "proxy__compat",
    a: "append-output",
    b: "background",
    c: "continue",
    d: "debug",
    e: "execute",
    h: "help",
    i: "input-file",
    k: "convert-links",
    l: "level",
    m: "mirror",
    n: "no",
    o: "output-file",
    p: "page-requisites",
    q: "quiet",
    r: "recursive",
    t: "tries",
    v: "verbose",
    w: "wait",
    x: "force-directories"
  },
  long: {
    ...valued("accept", "accept-regex", "append-output", "base", "bind-address", "bind-dns-address", "body-data", "body-file", "ca-certificate", "ca-directory", "certificate", "certificate-type", "compression", "config", "connect-timeout", "crl-file", "cut-dirs", "default-page", "directory-prefix", "dns-servers", "dns-timeout", "domains", "dot-style", "egd-file", "exclude-directories", "exclude-domains", "execute", "follow-tags", "ftp-password", "ftp-user", "header", "hsts-file", "http-passwd", "http-password", "http-user", "ignore-tags", "include-directories", "input-file", "input-metalink", "level", "limit-rate", "load-cookies", "local-encoding", "rejected-log", "max-redirect", "metalink-index", "method", "no", "output-document", "output-file", "password", "pinnedpubkey", "post-data", "post-file", "prefer-family", "preferred-location", "ciphers", "private-key", "private-key-type", "progress", "proxy__compat", "proxy-passwd", "proxy-password", "proxy-user", "quota", "random-file", "read-timeout", "referer", "regex-type", "reject", "reject-regex", "remote-encoding", "retry-on-http-error", "save-cookies", "secure-protocol", "start-pos", "timeout", "tries", "use-askpass", "user", "user-agent", "wait", "waitretry", "warc-dedup", "warc-file", "warc-header", "warc-max-size", "warc-tempdir"),
    ...flags("adjust-extension", "ask-password", "auth-no-challenge", "background", "backup-converted", "backups", "cache", "check-certificate", "clobber", "continue", "convert-file-only", "convert-links", "content-disposition", "content-on-error", "cookies", "debug", "delete-after", "directories", "dns-cache", "dont-remove-listing", "follow-ftp", "force-directories", "force-html", "ftp-stmlf", "ftps-clear-data-connection", "ftps-fallback-to-ftp", "ftps-implicit", "ftps-resume-ssl", "glob", "help", "host-directories", "hsts", "html-extension", "htmlify", "http-keep-alive", "https-only", "ignore-case", "ignore-length", "inet4-only", "inet6-only", "iri", "keep-badhash", "keep-session-cookies", "metalink-over-http", "mirror", "netrc", "no-clobber", "no-config", "no-parent", "page-requisites", "parent", "passive-ftp", "preserve-permissions", "show-progress", "protocol-directories", "proxy", "quiet", "random-wait", "recursive", "relative", "remove-listing", "report-speed", "restrict-file-names", "retr-symlinks", "retry-connrefused", "retry-on-host-error", "save-headers", "server-response", "span-hosts", "spider", "strict-comments", "timestamping", "if-modified-since", "unlink", "trust-server-names", "use-server-timestamps", "verbose", "version", "warc-cdx", "warc-compression", "warc-digests", "warc-keep-log", "wdebug", "xattr")
  }
};
var HTTPIE_OPTIONS = {
  short: {
    A: "auth-type",
    F: "follow",
    I: "ignore-stdin",
    P: "history-print",
    S: "stream",
    a: "auth",
    b: "body",
    c: "continue",
    d: "download",
    f: "form",
    h: "headers",
    j: "json",
    m: "meta",
    o: "output",
    p: "print",
    q: "quiet",
    s: "style",
    v: "verbose",
    x: "compress"
  },
  long: {
    ...valued("boundary", "raw", "pretty", "style", "response-charset", "response-mime", "format-options", "print", "history-print", "output", "session", "session-read-only", "auth", "auth-type", "proxy", "max-redirects", "max-headers", "timeout", "verify", "ssl", "ciphers", "cert", "cert-key", "cert-key-pass", "default-scheme"),
    ...flags("json", "form", "multipart", "compress", "no-unsorted", "no-sorted", "unsorted", "sorted", "headers", "meta", "body", "verbose", "all", "stream", "download", "continue", "quiet", "ignore-netrc", "offline", "follow", "check-status", "path-as-is", "chunked", "ignore-stdin", "help", "manual", "version", "traceback", "debug")
  }
};
var XH_OPTIONS = {
  short: {
    "4": "ipv4",
    "6": "ipv6",
    A: "auth-type",
    F: "follow",
    I: "ignore-stdin",
    P: "history-print",
    S: "stream",
    V: "version",
    a: "auth",
    b: "body",
    c: "continue",
    d: "download",
    f: "form",
    h: "headers",
    j: "json",
    m: "meta",
    o: "output",
    p: "print",
    q: "quiet",
    s: "style",
    v: "verbose",
    x: "compress"
  },
  long: {
    ...valued("raw", "pretty", "format-options", "style", "response-charset", "response-mime", "print", "history-print", "output", "session", "session-read-only", "auth-type", "auth", "bearer", "unstable-m-sig-id", "unstable-m-sig-key", "unstable-m-sig-alg", "unstable-m-sig-comp", "max-redirects", "timeout", "proxy", "verify", "cert", "cert-key", "ssl", "default-scheme", "http-version", "resolve", "interface", "unix-socket", "generate"),
    ...flags("json", "form", "multipart", "headers", "body", "meta", "verbose", "debug", "all", "quiet", "stream", "compress", "download", "continue", "ignore-netrc", "offline", "check-status", "follow", "native-tls", "https", "ipv4", "ipv6", "ignore-stdin", "curl", "curl-long", "help", "version")
  }
};
var CLIENT_OPTIONS = {
  curl: CURL_OPTIONS,
  wget: WGET_OPTIONS,
  http: HTTPIE_OPTIONS,
  https: HTTPIE_OPTIONS,
  xh: XH_OPTIONS,
  xhs: XH_OPTIONS
};
function clientUrlSlots(client, args) {
  const { options, operandAt } = parseOptions(args, CLIENT_OPTIONS[client]);
  if (client === "curl")
    return [...operandAt, ...options.filter(([name]) => name === "url").map(([, , at]) => at)];
  if (client === "wget")
    return operandAt;
  const [first, second] = operandAt;
  if (first === undefined)
    return [];
  return second !== undefined && /^[A-Za-z]+$|[$`]/.test(args[first]) ? [first, second] : [first];
}
var RENDER_API_CLIENTS = new Map([
  ["curl", CURL_OPTIONS],
  ["wget", WGET_OPTIONS],
  ["http", HTTPIE_OPTIONS],
  ["https", HTTPIE_OPTIONS],
  ["xh", XH_OPTIONS],
  ["xhs", XH_OPTIONS],
  ["xhttps", XH_OPTIONS]
]);
var CURL_VALUE_LETTERS = valueLetters(CURL_OPTIONS);
var CURL_TEXT_OPTIONS = /^--(?:data(?:-\w+)?|json|form(?:-string)?|header|output|cookie|user-agent|referer)$/;
var READ_METHOD = /^(?:GET|HEAD)$/i;
var CURL_QUERY_DATA = new Set(["data", "data-ascii", "data-binary", "data-raw", "data-urlencode", "json"]);
var CURL_BODY = new Set(["form", "form-string", "upload-file"]);
var WGET_BODY = new Set(["post-data", "post-file", "body-data", "body-file"]);
var HTTP_CLIENT_CONFIG_VARS = "HOME|XDG_CONFIG_HOME|CURL_HOME|WGETRC|SYSTEM_WGETRC|HTTPIE_CONFIG_DIR|XH_CONFIG_DIR";
var HTTP_CLIENT_CONFIG_SET = new RegExp(String.raw`(?:^|[^\w$])(${HTTP_CLIENT_CONFIG_VARS})\+?=|\b(?:read|mapfile|readarray|printf\s+-v)\b[^\n;&|]*?\b(${HTTP_CLIENT_CONFIG_VARS})\b`);
var ITEM_SEPARATORS = ["==@", "=@", ":=@", ":@", "==", ":=", "=", "@", ":"];
var BODY_ITEM_SEPARATORS = new Set(["=", "=@", ":=", ":=@", "@"]);
function clientWords(cmd, values, oneWordFills = false) {
  const written = writtenArgTexts(cmd);
  const known = values.every((value, i) => written[i] !== undefined ? !splitsIntoWords(written[i]) : !/[$\x60]/.test(value) && !(cmd.pos === undefined && value.includes(FILLED) && !oneWordFills));
  const filled = (value) => cmd.pos === undefined && value.includes(FILLED);
  return known ? values.map((value, i) => ({ value, unread: written[i] !== undefined && /[$\x60]/.test(value) && expands(written[i]) || filled(value) })) : null;
}
function writtenArgTexts(cmd) {
  const words = argumentWords(cmd);
  if (words.length || cmd.pos !== undefined || !cmd.script || cmd.argsAreValues || !cmd.args.some((a) => /[$\x60]/.test(a)))
    return words.map((w) => w.word);
  let texts;
  try {
    texts = viewShell(cmd.raw).commandAt(0)?.argTexts?.slice(-cmd.args.length) ?? [];
  } catch {
    return [];
  }
  const bare = (t) => t.replace(/['"\\]/g, "");
  return texts.length === cmd.args.length && texts.every((t, i) => bare(t) === bare(cmd.args[i])) ? texts : [];
}
function expands(word) {
  let quote = null;
  for (let i = 0;i < word.length; i++) {
    const ch = word[i];
    if (quote === "'") {
      if (ch === "'")
        quote = null;
    } else if (ch === "\\")
      i++;
    else if (ch === '"')
      quote = quote ? null : '"';
    else if (ch === "'" && !quote)
      quote = "'";
    else if (ch === "$" || ch === "`")
      return true;
  }
  return false;
}
var unreadAt = (value) => value.search(/[$\x60]|\{\}/);
var pinnedUnread = (value) => {
  const start = value.slice(0, unreadAt(value));
  return start !== "" && !start.startsWith("-");
};
function itemSeparator(item) {
  let found = null;
  let at = Infinity;
  for (const sep of ITEM_SEPARATORS) {
    const i = item.indexOf(sep);
    if (i >= 0 && (i < at || i === at && sep.length > found.length))
      [found, at] = [sep, i];
  }
  return found;
}
function curlUnproven(parsed, words) {
  const config = parsed.options.find(([name]) => name === "config" || name === "variable");
  if (config)
    return config[0] === "config" ? "it reads options from a config file (--config)" : "--variable sets values the guard does not read";
  const expand = parsed.optionNames.find((n) => n.startsWith("--expand-"));
  if (expand)
    return `${expand} fills in a value the guard does not read`;
  const transfers = [[]];
  for (const option of parsed.options) {
    if (option[0] === "next")
      transfers.push([]);
    else
      transfers[transfers.length - 1].push(option);
  }
  const nextAt = parsed.options.filter(([name]) => name === "next").map(([, , at]) => at);
  for (const [t, options] of transfers.entries()) {
    const operands = parsed.operandAt.filter((at) => nextAt.filter((n) => n < at).length === t);
    const method = options.filter(([name]) => name === "request").at(-1);
    if (method && words[method[2]]?.unread)
      return "its method is in a variable";
    if (method && !READ_METHOD.test(method[1] ?? ""))
      return `it sends ${method[1] ?? "no method"}`;
    const query = options.filter(([name]) => name === "get" || name === "no-get").at(-1)?.[0] === "get";
    const body = options.find(([name]) => CURL_BODY.has(name) || CURL_QUERY_DATA.has(name) && !query);
    if (body)
      return `--${body[0]} sends a body`;
    if (operands.some((at) => words[at].unread && !pinnedUnread(words[at].value)))
      return "a variable can stand for an option";
  }
  return null;
}
function wgetUnproven(parsed, words) {
  const startup = parsed.options.find(([name]) => name === "config" || name === "execute");
  if (startup)
    return `--${startup[0]} runs wgetrc commands, which can set a method or a body`;
  const body = parsed.options.find(([name]) => WGET_BODY.has(name));
  if (body)
    return `--${body[0]} sends a body`;
  const method = parsed.options.filter(([name]) => name === "method").at(-1);
  if (method && words[method[2]]?.unread)
    return "its method is in a variable";
  if (method && !READ_METHOD.test(method[1] ?? ""))
    return `it sends ${method[1] ?? "no method"}`;
  return parsed.operandAt.some((at) => words[at].unread && !pinnedUnread(words[at].value)) ? "a variable can stand for an option" : null;
}
function httpieUnproven(cmd, parsed, words) {
  const raw = parsed.options.find(([name]) => name === "raw" || name === "multipart");
  if (raw)
    return `--${raw[0]} sends a body`;
  const [first, ...rest] = parsed.operandAt;
  if (first === undefined)
    return null;
  const { value: lead, unread: leadUnread } = words[first];
  const methodWord = rest.length > 0 && (leadUnread ? /^[A-Za-z]*$/.test(lead.slice(0, unreadAt(lead))) : /^[A-Za-z]+$/.test(lead));
  const [url, ...items] = methodWord ? rest : [first, ...rest];
  if (methodWord && leadUnread)
    return "its method is in a variable";
  if (methodWord && !READ_METHOD.test(lead))
    return `it sends ${lead.toUpperCase()}`;
  if (words[url].unread && !pinnedUnread(words[url].value))
    return "a variable can stand for an option";
  for (const at of items) {
    const { value, unread } = words[at];
    if (unread && !/^[^=:@\\]+(?::[^=@]|==)/.test(value.slice(0, unreadAt(value))))
      return "a variable can make an item a body field";
    if (!unread && value.includes("\\"))
      return "an item escapes a character, which the guard does not read";
    if (!unread && BODY_ITEM_SEPARATORS.has(itemSeparator(value) ?? ""))
      return "a request item is a body field";
  }
  if (parsed.options.filter(([name]) => name === "ignore-stdin" || name === "no-ignore-stdin").at(-1)?.[0] === "ignore-stdin")
    return null;
  if (!methodWord)
    return "it names no method, so it sends a POST when its input is not a terminal: write GET before the URL, or add --ignore-stdin";
  const fed = cmd.hasInputRedirect || !!cmd.stdinFiles?.length || cmd.pipedInput !== undefined || cmd.pos !== undefined && !!cmd.script?.pipedInto.has(cmd.pos);
  if (fed)
    return "its input is sent as the body";
  return inputKnown(cmd) ? null : "the guard can't tell what reaches its input, which it sends as the body; add --ignore-stdin";
}
function inputKnown(cmd) {
  if (cmd.pos === undefined || !cmd.script)
    return false;
  let tree;
  try {
    tree = parseShell(cmd.script.command);
  } catch {
    return false;
  }
  const fromInput = (node) => (node.redirects ?? []).some((r) => String(r.operator ?? "").startsWith("<"));
  const reach = (node, plain) => {
    if (!node || typeof node !== "object")
      return null;
    if (Array.isArray(node)) {
      for (const child of node) {
        const found = reach(child, plain);
        if (found !== null)
          return found;
      }
      return null;
    }
    if (node.type === "Command" && node.pos === cmd.pos)
      return plain;
    const keeps = plain && (node.type === undefined || PLAIN_LINE_NODES.has(node.type) && (node.type === "Command" || !fromInput(node)));
    for (const child of Object.values(node)) {
      const found = reach(child, keeps);
      if (found !== null)
        return found;
    }
    return null;
  };
  return reach(tree, true) === true;
}
function clientContextUnproven(cmd, line) {
  const config = HTTP_CLIENT_CONFIG_SET.exec(line);
  if (config)
    return `the line sets ${config[1] ?? config[2]}, which can point it at another config file`;
  let tree;
  try {
    tree = parseShell(line);
  } catch {
    return "the guard can't read the line around it";
  }
  const defines = (node) => !!node && typeof node === "object" && (Array.isArray(node) ? node.some(defines) : node.type === "Function" && RENDER_API_CLIENTS.has(line.slice(node.name?.pos, node.name?.end)) || Object.values(node).some(defines));
  if (defines(tree))
    return `the line defines a function named ${cmd.name}`;
  const steps = extractCommands(line);
  if (steps.some((c) => c.name === "alias" && c.args.some((a) => RENDER_API_CLIENTS.has(a.split("=")[0]))))
    return `the line defines an alias named after an HTTP client`;
  return steps.some((c) => c.name === "source" || c.name === ".") ? "the line sources a file, which can change it" : null;
}
function renderApiClientUnproven(cmd, line, oneWordFills = false) {
  const table = RENDER_API_CLIENTS.get(cmd.name);
  if (!table)
    return null;
  const emitted = expandedEmitter(cmd);
  const words = emitted && clientWords(cmd, emitted.args, oneWordFills);
  if (!words)
    return "a variable, or a word xargs or find fills in, can add options or a body to it";
  const context = clientContextUnproven(cmd, line);
  if (context)
    return context;
  const parsed = parseOptions(words.map((w) => w.value), table);
  if (parsed.unknown.length)
    return `the guard does not know its option ${parsed.unknown[0]}`;
  const padded = [...words, { value: "", unread: true }];
  return cmd.name === "curl" ? curlUnproven(parsed, padded) : cmd.name === "wget" ? wgetUnproven(parsed, padded) : httpieUnproven(cmd, parsed, padded);
}
function shellReadsInput(cmd) {
  if (!SHELLS.has(cmd.name) || shellScript(cmd.name, cmd.args))
    return false;
  const spec = SHELL_VALUE_OPTIONS[cmd.name] ?? SHELL_VALUE_OPTIONS.bash;
  for (let i = 0;i < cmd.args.length; i++) {
    const a = cmd.args[i];
    if (a === "--")
      return i + 1 >= cmd.args.length || /^\/(?:dev|proc)\//.test(cmd.args[i + 1]);
    if (!/^[-+]/.test(a))
      return /^\/(?:dev|proc)\//.test(a);
    if (/^-[A-Za-z]*s/.test(a))
      return true;
    if (a.startsWith("--") ? spec.long.has(a) : spec.short.includes(a[a.length - 1]))
      i++;
  }
  return true;
}
function renderApiLineReason(commands, line) {
  const collect = (cmd, via, oneWordFills, depth) => {
    const runs = execRuns(cmd);
    if (runs.length && depth >= EXEC_NESTING_MAX)
      return [{ cmd, via, oneWordFills, tooDeep: true }];
    return [{ cmd, via, oneWordFills }, ...runs.flatMap(({ via: how, inner, tail }) => {
      const inside = innerSteps(inner, tail);
      const fills = how.startsWith("find") || how === "xargs" && xargsReplaceString(cmd.args) !== null;
      return inside === RUNS_VARIABLE ? [] : inside.flatMap((step) => collect(step, via ?? how, fills, depth + 1));
    })];
  };
  const all = commands.flatMap((cmd) => collect(cmd, undefined, false, 0));
  const names = (text) => /api\.render\.com/i.test(text);
  const mayName = ({ cmd }) => cmd.args.some(names) || !!expandedEmitter(cmd)?.args.some(names);
  if (!names(line) && !all.some(mayName))
    return null;
  for (const { cmd, via, oneWordFills, tooDeep } of all) {
    const why = tooDeep ? "it nests xargs or find too deeply for the guard to follow" : shellReadsInput(cmd) ? "it runs commands from its input, which the guard can't read" : renderApiClientUnproven(cmd, line, oneWordFills);
    if (why)
      return via ? `${via} runs a refused request. ${renderApiRefusal(cmd.name, why)}` : renderApiRefusal(cmd.name, why);
  }
  return null;
}
function renderApiRefusal(program, why) {
  const client = RENDER_API_CLIENTS.has(program) && program !== "curl" && program !== "wget";
  return `Raw Render API request refused: this line names api.render.com, and ${program} on it may send something other than a GET or HEAD (${why}). ` + "Make a Render change with the mcp__nanoclaw__propose_render_change tool, which shows an approval card, instead of retrying it in another form; " + "for one that tool does not take, such as deleting, suspending or creating a service or database, ask the operator. " + `A read runs when it is a GET or HEAD with no body, no config file, and no variable in its method or outside double quotes${client ? ", with GET named before the URL" : ""}.`;
}
var RENDER_RESOURCE_ID_IN_TEXT = new RegExp(String.raw`(?<![a-z0-9-])[a-z]{3}-[a-z0-9]{20}(?:-[a-z])?(?![a-z0-9-])`, "g");
function renderResourceIds(args) {
  return args.flatMap((a) => a.match(RENDER_RESOURCE_ID_IN_TEXT) ?? []);
}
function expandPath(p) {
  return p.replace(/^~(?=\/|$)/, HOME).replace(/^\$\{?HOME\}?(?=\/|$)/, HOME);
}
function normalizePath(p) {
  const expanded = expandPath(p);
  const resolved = pathResolve2(expanded);
  try {
    return realpathSync4(resolved);
  } catch {
    return resolved;
  }
}
function isProtectedAbsolutePath(abs) {
  if (/^\/+$/.test(abs))
    return true;
  if (/^\/(?:usr|etc|System|private\/etc|bin|sbin|opt\/homebrew|var|Library|Applications)(?:\/|$)/.test(abs))
    return true;
  if (abs === HOME || abs === HOME + "/")
    return true;
  for (const dir of PROTECTED_HOME_DIRS) {
    const prefix = `${HOME}/${dir}`;
    if (abs === prefix || abs.startsWith(prefix + "/"))
      return true;
  }
  return false;
}
function isProtectedPath(p) {
  if (/^~\/?$/.test(p) || /^\$\{?HOME\}?\/?$/.test(p) || /^\/+$/.test(p))
    return true;
  if (/^~\/\*$/.test(p) || /^\$\{?HOME\}?\/\*$/.test(p))
    return true;
  if (/^\/\*/.test(p) || /^\.\.(?:\/|$)/.test(p))
    return true;
  return isProtectedAbsolutePath(normalizePath(p));
}
function isSafePath(p) {
  const normalized = normalizePath(p);
  return SAFE_PATH_PATTERNS.some((pat) => pat.test(normalized));
}
function walkCommandNodes(node, out = []) {
  if (!node || typeof node !== "object")
    return out;
  switch (node.type) {
    case "Command":
      out.push(node);
      hostCommands.push(node);
      try {
        walkPartsForSubstitutions(node.name, out);
        for (const s of node.suffix || [])
          walkPartsForSubstitutions(s, out);
        for (const p of node.prefix || []) {
          walkPartsForSubstitutions(p?.value, out);
          for (const w of p?.array || [])
            walkPartsForSubstitutions(w, out);
        }
        walkRedirectsForCommands(node.redirects, out);
      } finally {
        hostCommands.pop();
      }
      return out;
    case "Statement":
      walkCommandNodes(node.command, out);
      walkRedirectsForCommands(node.redirects, out);
      return out;
    case "If":
    case "While":
      walkCommandNodes(node.clause, out);
      walkCommandNodes(node.then, out);
      walkCommandNodes(node.body, out);
      walkCommandNodes(node.else, out);
      return out;
    case "Case":
      walkPartsForSubstitutions(node.word, out);
      for (const item of node.items || []) {
        for (const w of item?.pattern || [])
          walkPartsForSubstitutions(w, out);
        walkCommandNodes(item?.body, out);
      }
      return out;
    case "TestCommand":
      walkTestExpression(node.expression, out);
      return out;
    case "ArithmeticCommand":
      collectCommandsInText(String(node.body ?? ""), out);
      return out;
    case "ArithmeticFor":
      for (const e of [node.initialize, node.test, node.update])
        walkArithmeticExpression(e, out);
      walkCommandNodes(node.body, out);
      return out;
    default:
      for (const w of node.wordlist || [])
        walkPartsForSubstitutions(w, out);
      for (const child of node.commands || [])
        walkCommandNodes(child, out);
      walkCommandNodes(node.body, out);
      walkCommandNodes(node.command, out);
      walkRedirectsForCommands(node.redirects, out);
      return out;
  }
}
var NESTED_COMMAND_NODES = new WeakSet;
var SUBSTITUTION_OF = new WeakMap;
var SUBSTITUTION_HOST = new WeakMap;
var SUBSTITUTION_TEXT = new WeakMap;
var SUBSTITUTION_VIEWS_MAX = 16;
var hostCommands = [];
function addNestedCommands(script, commands) {
  if (script && typeof script === "object" && hostCommands.length && !SUBSTITUTION_HOST.has(script))
    SUBSTITUTION_HOST.set(script, hostCommands[0]);
  for (const inner of walkCommandNodes(script)) {
    if (!NESTED_COMMAND_NODES.has(inner)) {
      NESTED_COMMAND_NODES.add(inner);
      if (script && typeof script === "object")
        SUBSTITUTION_OF.set(inner, script);
    }
    commands.push(inner);
  }
}
function traceSubstitutionPipes(nested, command) {
  const byNode = new Map(nested);
  let views = 0;
  const inSub = new Map;
  for (const [n, c] of nested) {
    const owner = SUBSTITUTION_OF.get(n);
    if (!owner)
      continue;
    const list = inSub.get(owner);
    if (list)
      list.push(c);
    else
      inSub.set(owner, [c]);
  }
  const done = new Set;
  for (const [node, cmd] of nested) {
    if (!SQL_CLIS[cmd.name] && cmd.name !== "snow")
      continue;
    const sub = SUBSTITUTION_OF.get(node);
    if (!sub || done.has(sub))
      continue;
    done.add(sub);
    const hostPos = SUBSTITUTION_HOST.get(sub)?.pos;
    const text = SUBSTITUTION_TEXT.get(sub);
    const withinCap = ++views <= SUBSTITUTION_VIEWS_MAX;
    const local = text && withinCap ? { writes: [], replaced: [], pipedInto: new Map, cds: [], links: new Map, command: text } : null;
    const hostView = typeof hostPos === "number" && withinCap ? { writes: [], replaced: [], pipedInto: new Map, cds: [], links: new Map, command: command.slice(0, hostPos) } : null;
    for (const c of inSub.get(sub) ?? []) {
      if (!SQL_CLIS[c.name] && c.name !== "snow" || !holdsVariable(c))
        continue;
      if (!withinCap) {
        c.expandAs = null;
        continue;
      }
      c.expandAs = [];
      if (local && c.pos !== undefined)
        c.expandAs.push({ ...c, script: local });
      if (hostView && typeof hostPos === "number" && !assignsInside(text?.slice(0, c.pos ?? 0), c)) {
        c.expandAs.push({ ...c, pos: hostPos, argsAreValues: true, script: hostView });
      }
    }
    const catDir = new Map;
    let dir;
    for (const c of inSub.get(sub) ?? []) {
      if (typeof dir === "string")
        catDir.set(c, dir);
      if (c.name !== "cd" && c.name !== "pushd")
        continue;
      const target = c.args.length === 1 && !/[$`*?]|^[+-]/.test(c.args[0]) ? c.args[0] : null;
      dir = target === null || dir === null ? null : target.startsWith("/") ? target : join4(dir ?? "", target);
    }
    const catFilesOf = (up) => {
      const at = catDir.get(up);
      return catOperands(up).flatMap((f) => at && !f.startsWith("/") ? [join4(at, f), f] : [f]);
    };
    const pipelines = [];
    pipelinesIn(sub, pipelines, 0);
    for (const pipeline of pipelines) {
      const stages = pipeline.commands || [];
      for (let i = 1;i < stages.length; i++) {
        const input = { texts: [], catFiles: [], from: [], textFrom: [], emitters: [] };
        for (const up of commandsIn(stages[i - 1], 0).map((n) => byNode.get(n)).filter((c) => !!c)) {
          if (!TEXT_EMITTERS.has(up.name) || up.stdoutFiles?.length)
            continue;
          input.texts.push(...emittedText(up));
          if (up.name === "cat")
            input.catFiles.push(...catFilesOf(up));
          if (up.pipedInput)
            (up.name === "cat" || up.name === "tee" ? input.from : input.textFrom).push(up.pipedInput);
          if (!holdsVariable(up))
            continue;
          if (!withinCap)
            input.unknown = true;
          if (hostView && typeof hostPos === "number" && !assignsInside(text?.slice(0, up.pos ?? 0), up)) {
            input.emitters.push({ ...up, pos: hostPos, argsAreValues: true, script: hostView });
          }
          if (local && up.pos !== undefined)
            input.emitters.push({ ...up, script: local });
        }
        for (const down of commandsIn(stages[i], 0).map((n) => byNode.get(n)).filter((c) => !!c)) {
          down.pipedInput = down.pipedInput ? { texts: [], catFiles: [], from: [down.pipedInput, input] } : input;
        }
      }
    }
  }
  for (const [, cmd] of nested)
    delete cmd.pos;
}
function assignsInside(text, cmd) {
  if (!text)
    return false;
  const names = [...cmd.args, ...(cmd.stdinExpanded ?? []).map((w) => w.plain)].flatMap((t) => [...t.matchAll(/\$\{?([A-Za-z_]\w*)/g)].map((m) => m[1]));
  return names.some((name) => new RegExp(`(?:^|[\\s;&|(])(?:export\\s+|local\\s+|declare\\s+)?${name}=`).test(text));
}
function commandsIn(node, depth, out = []) {
  if (!node || typeof node !== "object" || depth > PIPE_NESTING_MAX)
    return out;
  if (Array.isArray(node)) {
    for (const child of node)
      commandsIn(child, depth, out);
    return out;
  }
  if (node.type === "Command") {
    out.push(node);
    return out;
  }
  for (const child of [node.commands, node.command, node.clause, node.then, node.else, node.body])
    commandsIn(child, depth + 1, out);
  for (const item of node.items || [])
    commandsIn(item?.body, depth + 1, out);
  return out;
}
function pipelinesIn(node, out, depth) {
  if (!node || typeof node !== "object" || depth > PIPE_NESTING_MAX)
    return;
  if (Array.isArray(node)) {
    for (const child of node)
      pipelinesIn(child, out, depth);
    return;
  }
  if (node.type === "Pipeline")
    out.push(node);
  if (node.type === "Command")
    return;
  for (const child of [node.commands, node.command, node.clause, node.then, node.else, node.body])
    pipelinesIn(child, out, depth + 1);
  for (const item of node.items || [])
    pipelinesIn(item?.body, out, depth + 1);
}
function walkPartsForSubstitutions(node, commands) {
  if (!node || typeof node !== "object")
    return;
  if (["CommandExpansion", "ProcessSubstitution", "CommandSubstitution", "Backtick"].includes(node.type)) {
    const sub = node.script ?? node.body ?? node.command;
    const text = typeof node.text === "string" ? node.text : "";
    if (sub && typeof sub === "object" && text)
      SUBSTITUTION_TEXT.set(sub, text.startsWith("`") ? text.slice(1, -1) : text.slice(2, -1));
    addNestedCommands(sub, commands);
  }
  if (node.type === "ArithmeticExpansion")
    collectCommandsInText(String(node.text ?? ""), commands);
  if (node.type === "ParameterExpansion") {
    walkPartsForSubstitutions(node.operand, commands);
    walkPartsForSubstitutions(node.slice?.offset, commands);
    walkPartsForSubstitutions(node.slice?.length, commands);
    walkPartsForSubstitutions(node.replace?.pattern, commands);
    walkPartsForSubstitutions(node.replace?.replacement, commands);
  }
  for (const part of node.parts || []) {
    walkPartsForSubstitutions(part, commands);
  }
}
function walkRedirectsForCommands(redirects, commands) {
  for (const r of redirects || []) {
    walkPartsForSubstitutions(r?.target, commands);
    if ((r?.operator === "<<" || r?.operator === "<<-") && !r.heredocQuoted) {
      collectCommandsInText(String(r.content ?? ""), commands);
    }
  }
}
function walkTestExpression(expr, commands) {
  if (!expr || typeof expr !== "object")
    return;
  walkPartsForSubstitutions(expr.operand?.type ? null : expr.operand, commands);
  walkPartsForSubstitutions(expr.left?.type ? null : expr.left, commands);
  walkPartsForSubstitutions(expr.right?.type ? null : expr.right, commands);
  for (const sub of [expr.operand, expr.left, expr.right, expr.expression]) {
    if (sub?.type)
      walkTestExpression(sub, commands);
  }
}
function walkArithmeticExpression(expr, commands) {
  if (!expr || typeof expr !== "object")
    return;
  if (expr.type === "ArithmeticWord")
    collectCommandsInText(String(expr.value ?? ""), commands);
  for (const sub of [expr.left, expr.right, expr.operand, expr.test, expr.consequent, expr.alternate, expr.expression]) {
    walkArithmeticExpression(sub, commands);
  }
}
function collectCommandsInText(text, commands) {
  if (!text.includes("$(") && !text.includes("`"))
    return;
  for (const inner of substitutionSpans(text)) {
    try {
      addNestedCommands(parseShell(inner), commands);
    } catch (e) {
      if (e instanceof ShellParseError)
        unreadScript ??= e;
      commands.push(...fallbackExtract(inner).map((c) => ({ __resolved: c })));
      collectCommandsInText(inner, commands);
    }
  }
}
function substitutionRanges(text, quoted = false) {
  const ranges = [];
  let double = false;
  for (let i = 0;i < text.length; i++) {
    if (text[i] === "\\") {
      i++;
      continue;
    }
    if (quoted && text[i] === '"') {
      double = !double;
      continue;
    }
    if (quoted && text[i] === "'" && !double) {
      const close = text.indexOf("'", i + 1);
      if (close < 0)
        break;
      i = close;
      continue;
    }
    if (text[i] === "`") {
      const close = text.indexOf("`", i + 1);
      if (close === -1)
        break;
      ranges.push([i + 1, close]);
      i = close;
      continue;
    }
    if (text[i] === "$" && text[i + 1] === "(") {
      if (text[i + 2] === "(") {
        i += 2;
        continue;
      }
      const close = substitutionClose(text, i + 2);
      if (close < 0 || close >= text.length) {
        ranges.push([i + 2, text.length]);
        break;
      }
      ranges.push([i + 2, close]);
      i = close;
    }
  }
  return ranges;
}
function substitutionSpans(text) {
  return substitutionRanges(text).map(([start, end]) => text.slice(start, end));
}
function splitEnvString(text) {
  const words = [];
  let word = "";
  let inWord = false;
  let quote = null;
  const ESCAPED = { t: "\t", n: `
`, v: "\v", f: "\f", r: "\r" };
  for (let i = 0;i < text.length; i++) {
    const ch = text[i];
    if (ch === "\\") {
      const next = text[++i];
      if (next === undefined)
        return null;
      if (quote === "'") {
        if (next === "\\" || next === "'")
          word += next;
        else
          word += ch + next;
        continue;
      }
      if (next === "c")
        break;
      if (next === "_") {
        if (quote === '"') {
          word += " ";
          continue;
        }
        if (inWord) {
          words.push(word);
          word = "";
          inWord = false;
        }
        continue;
      }
      if (next in ESCAPED)
        word += ESCAPED[next];
      else if ("\\\"'#$ ".includes(next))
        word += next;
      else
        return null;
      inWord = true;
      continue;
    }
    if (quote === "'") {
      if (ch === "'")
        quote = null;
      else
        word += ch;
      continue;
    }
    if (ch === "$")
      return null;
    if (quote === '"') {
      if (ch === '"')
        quote = null;
      else
        word += ch;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      inWord = true;
      continue;
    }
    if (ch === "#" && !inWord)
      break;
    if (/\s/.test(ch)) {
      if (inWord) {
        words.push(word);
        word = "";
        inWord = false;
      }
      continue;
    }
    word += ch;
    inWord = true;
  }
  if (quote)
    return null;
  if (inWord)
    words.push(word);
  return words;
}
function stripWrappers(word, rest) {
  let name = commandName(word);
  let args = rest;
  let chdir;
  const env = [];
  while (WRAPPERS.has(name) && args.length > 0) {
    let skip = 0;
    if (name === "sudo") {
      while (skip < args.length && args[skip].startsWith("-") && args[skip] !== "--") {
        const dir = sudoChdir(args[skip], args[skip + 1]);
        if (dir !== undefined)
          chdir = chdir === undefined || dir.startsWith("/") ? dir : `${chdir}/${dir}`;
        skip += optionWords(args[skip], "aCcDghpRrTtUu", SUDO_LONG_VALUE_OPTIONS, SUDO_LONG_FLAGS);
      }
      if (args[skip] === "--")
        skip += 1;
      while (skip < args.length && /^\w+=/.test(args[skip]))
        env.push(args[skip++]);
    } else if (name === "env") {
      while (skip < args.length && (args[skip].startsWith("-") || /^\w+=/.test(args[skip]))) {
        const a = args[skip];
        if (/^\w+=/.test(a))
          env.push(a);
        if (a === "-S" || a === "--split-string" || /^(?:-S.|--split-string=)/.test(a)) {
          const inline = a.startsWith("--split-string=") ? a.slice("--split-string=".length) : a.length > 2 && a.startsWith("-S") ? a.slice(2) : null;
          const words = splitEnvString(inline ?? args[skip + 1] ?? "");
          if (words === null) {
            name = "eval";
            args = [];
            break;
          }
          args = [...args.slice(0, skip), ...words, ...args.slice(skip + (inline === null ? 2 : 1))];
          continue;
        }
        const dir = a === "-C" || a === "--chdir" ? args[skip + 1] : a.startsWith("--chdir=") ? a.slice("--chdir=".length) : /^-C./.test(a) ? a.slice(2) : undefined;
        if (dir !== undefined)
          chdir = chdir === undefined || dir.startsWith("/") ? dir : `${chdir}/${dir}`;
        skip += a === "-u" || a === "--unset" || a === "-C" || a === "--chdir" ? 2 : 1;
      }
    } else if (name === "nice") {
      while (skip < args.length && args[skip].startsWith("-") && args[skip] !== "--") {
        skip += args[skip] === "-n" || args[skip] === "--adjustment" ? 2 : 1;
      }
      if (args[skip] === "--")
        skip += 1;
    } else if (name === "timeout" || name === "gtimeout") {
      while (skip < args.length && args[skip].startsWith("-") && args[skip] !== "--") {
        skip += optionWords(args[skip], "ks", TIMEOUT_LONG_VALUE_OPTIONS, TIMEOUT_LONG_FLAGS);
      }
      if (args[skip] === "--")
        skip += 1;
      skip += 1;
    } else if (name === "command" || name === "builtin") {
      while (skip < args.length && args[skip].startsWith("-") && args[skip] !== "--")
        skip += 1;
      if (args[skip] === "--")
        skip += 1;
    } else if (name === "pnpm" || name === "yarn") {
      while (skip < args.length && args[skip].startsWith("-"))
        skip += 1;
      if (!(skip < args.length && (args[skip] === "exec" || args[skip] === "dlx")))
        break;
      skip += 1;
    } else if (name === "exec") {
      while (skip < args.length && args[skip].startsWith("-") && args[skip] !== "--") {
        skip += optionWords(args[skip], "a");
      }
      if (args[skip] === "--")
        skip += 1;
    } else if (name === "onecli") {
      if (args[0] !== "run")
        break;
      const split = args.indexOf("--");
      if (split >= 0)
        skip = split + 1;
      else {
        skip = 1;
        while (skip < args.length && args[skip].startsWith("-"))
          skip += args[skip] === "--agent" || args[skip] === "--gateway" ? 2 : 1;
      }
    } else if (name === "npx" || name === "bunx") {
      while (skip < args.length && args[skip].startsWith("-")) {
        skip += args[skip] === "-p" || args[skip] === "--package" ? 2 : 1;
      }
    } else if (name === "stdbuf") {
      while (skip < args.length && args[skip].startsWith("-") && args[skip] !== "--") {
        skip += optionWords(args[skip], "ioe", new Set(["--input", "--output", "--error"]));
      }
      if (args[skip] === "--")
        skip += 1;
    } else if (name === "setsid") {
      while (skip < args.length && args[skip].startsWith("-") && args[skip] !== "--")
        skip += 1;
      if (args[skip] === "--")
        skip += 1;
    } else if (name === "nohup" || name === "time") {
      while (skip < args.length && args[skip].startsWith("-") && args[skip] !== "--") {
        skip += name === "time" ? optionWords(args[skip], "of", new Set(["--output", "--format"]), new Set(["--append", "--verbose", "--portability", "--quiet"])) : 1;
      }
      if (args[skip] === "--")
        skip += 1;
    }
    if (skip >= args.length)
      break;
    name = commandName(args[skip]);
    args = args.slice(skip + 1);
  }
  return { name, args, env, ...chdir !== undefined ? { chdir } : {} };
}
var BRACE_EXPANSION_MAX = 1024;
function braceExpand(text) {
  const out = [];
  const walk = (s) => {
    for (let i = 0;i < s.length; i++) {
      const c = s[i];
      if (c === "\\") {
        i++;
        continue;
      }
      if (c === "'") {
        i = s.indexOf("'", i + 1);
        if (i < 0)
          break;
        continue;
      }
      if (c === '"') {
        for (i++;i < s.length && s[i] !== '"'; i++)
          if (s[i] === "\\")
            i++;
        continue;
      }
      if (c !== "{" || s[i - 1] === "$")
        continue;
      const commas = [];
      let depth = 0, end = -1;
      for (let j = i + 1;j < s.length && end < 0; j++) {
        const d = s[j];
        if (d === "\\") {
          j++;
          continue;
        }
        if (d === "'") {
          j = s.indexOf("'", j + 1);
          if (j < 0)
            break;
          continue;
        }
        if (d === '"') {
          for (j++;j < s.length && s[j] !== '"'; j++)
            if (s[j] === "\\")
              j++;
          continue;
        }
        if (d === "{" && s[j - 1] !== "$")
          depth++;
        else if (d === "}") {
          if (depth === 0)
            end = j;
          else
            depth--;
        } else if (d === "," && depth === 0)
          commas.push(j);
      }
      if (end < 0)
        break;
      const inner = s.slice(i + 1, end);
      let alts = null;
      if (commas.length) {
        alts = [];
        let from = i + 1;
        for (const k of [...commas, end]) {
          alts.push(s.slice(from, k));
          from = k + 1;
        }
      } else {
        const m = inner.match(/^(-?\d+|[A-Za-z])\.\.(-?\d+|[A-Za-z])(?:\.\.(-?\d+))?$/);
        const numeric = m && /\d/.test(m[1]) && /\d/.test(m[2]);
        if (m && (numeric || /^[A-Za-z]$/.test(m[1]) && /^[A-Za-z]$/.test(m[2]))) {
          const a = numeric ? Number(m[1]) : m[1].charCodeAt(0), b = numeric ? Number(m[2]) : m[2].charCodeAt(0);
          if (!Number.isSafeInteger(a) || !Number.isSafeInteger(b) || !Number.isSafeInteger(Number(m[3] ?? 1)))
            return false;
          const step = Math.abs(Number(m[3] ?? 1)) || 1;
          if (Math.abs(b - a) / step >= BRACE_EXPANSION_MAX)
            return false;
          const width = numeric && /^-?0\d/.test(m[1] + " " + m[2]) ? Math.max(m[1].length, m[2].length) : 0;
          alts = [];
          for (let v = a;a <= b ? v <= b : v >= b; v += a <= b ? step : -step) {
            alts.push(numeric ? v < 0 ? "-" + String(-v).padStart(width - 1, "0") : String(v).padStart(width, "0") : String.fromCharCode(v));
          }
        }
      }
      if (!alts)
        continue;
      const pre = s.slice(0, i), post = s.slice(end + 1);
      for (const alt of alts)
        if (!walk(pre + alt + post))
          return false;
      return true;
    }
    out.push(s);
    return out.length <= BRACE_EXPANSION_MAX;
  };
  return walk(text) ? out : null;
}
function wordArgs(word) {
  const text = String(word?.text ?? "");
  if (!text.includes("{"))
    return [wordValue(word)];
  const words = braceExpand(text);
  if (words && words.length === 1 && words[0] === text)
    return [wordValue(word)];
  return words && words.filter((w) => w !== "").map((w) => shellUnquote(w));
}
function resolveCommand(node) {
  if (!node.name)
    return null;
  const env = (node.prefix || []).filter((p) => p?.type === "Assignment" && typeof p.name === "string").map((p) => `${p.name}=${p.value?.value ?? p.value?.text ?? ""}`);
  const expanded = [node.name, ...node.suffix || []].map(wordArgs);
  const blocked = expanded.some((w) => w === null);
  const words = blocked ? ["eval"] : expanded.flat();
  const first = blocked || expanded[0].length !== 1 || expanded[0][0] !== wordValue(node.name) ? words[0] ?? "" : node.name.value || "";
  const stripped = stripWrappers(first, words.slice(1));
  const { name, args, chdir } = stripped;
  env.push(...stripped.env);
  const hasInputRedirect = (node.redirects || []).some((r) => ["<<", "<<<", "<<-"].includes(r.operator));
  const stdinTexts = [];
  const stdinExpanded = [];
  const stdinFiles = [];
  const stdoutFiles = [];
  let stdoutLast;
  const outputs = [];
  const inputs = [];
  for (const r of node.redirects || []) {
    const onStdout = r?.fileDescriptor === undefined || r?.fileDescriptor === 1;
    if (onStdout && /^(?:>|>>|>\||&>|&>>|<>|>&)$/.test(r?.operator ?? ""))
      outputs.push(r);
    if (/^(?:<<|<<-|<<<|<|<>)$/.test(r?.operator ?? ""))
      inputs.push(r);
    if ([">", ">>", ">|", "&>", "&>>"].includes(r?.operator) && onStdout) {
      stdoutFiles.push(wordValue(r.target));
      stdoutLast = wordValue(r.target);
    }
    if (r?.operator === "<>" && r?.fileDescriptor === 1)
      stdoutLast = wordValue(r.target);
    if (r?.operator === ">&" && onStdout) {
      const target = wordValue(r.target);
      stdoutLast = /^(?:\d+|-)$/.test(target) ? `&${target}` : target;
    }
    if (r?.operator === "<<" || r?.operator === "<<-") {
      stdinTexts.push(String(r.content ?? ""));
      if (!r.heredocQuoted)
        stdinExpanded.push(heredocBodyWord(String(r.content ?? "")));
    } else if (r?.operator === "<<<") {
      stdinTexts.push(wordValue(r.target));
      if (!String(r.target?.text ?? "").startsWith("'"))
        stdinExpanded.push({ ...heredocWord(wordValue(r.target)), span: [r.target?.pos, r.target?.end] });
    } else if (r?.operator === "<" || r?.operator === "<>")
      stdinFiles.push(wordValue(r.target));
  }
  const rawParts = [node.name.text || node.name.value, ...(node.suffix || []).map((s) => s.text || s.value)];
  return {
    name,
    args,
    raw: rawParts.join(" "),
    env,
    ...chdir !== undefined ? { chdir } : {},
    hasInputRedirect,
    pos: typeof node.pos === "number" ? node.pos : undefined,
    ...stdinTexts.length ? { stdinTexts } : {},
    ...stdinExpanded.length ? { stdinExpanded } : {},
    ...stdinFiles.length ? { stdinFiles } : {},
    ...stdoutFiles.length ? { stdoutFiles } : {},
    ...stdoutLast !== undefined ? { stdoutLast } : {},
    ...outputs.length === 1 && (outputs[0].operator === ">" || outputs[0].operator === ">|") ? { stdoutReplaced: wordValue(outputs[0].target) } : {},
    ...inputs.length === 1 && inputs[0].operator === "<<" && inputs[0].heredocQuoted && (inputs[0].fileDescriptor === undefined || inputs[0].fileDescriptor === 0) ? { quotedHeredoc: String(inputs[0].content ?? "") } : {}
  };
}
function wordValue(word) {
  const value = String(word?.value ?? word?.text ?? "");
  return typeof word?.text === "string" && word.text === value && /['"\\]/.test(value) ? shellUnquote(value) : value;
}
function unescapeCommandWord(word) {
  return word.replace(/\\\n/g, "").replace(/\\(.)/gs, "$1");
}
function commandName(word) {
  return unescapeCommandWord(word).replace(/^.*\//, "");
}
function sudoChdir(arg, next) {
  if (arg.startsWith("--")) {
    const [name, value] = arg.includes("=") ? [arg.slice(0, arg.indexOf("=")), arg.slice(arg.indexOf("=") + 1)] : [arg, next];
    return name.length > 4 && "--chdir".startsWith(name) ? value : undefined;
  }
  const at = [...arg.slice(1)].findIndex((c) => "aCcDghpRrTtUu".includes(c)) + 1;
  if (at === 0 || arg[at] !== "D")
    return;
  return at === arg.length - 1 ? next : arg.slice(at + 1);
}
var TIMEOUT_LONG_VALUE_OPTIONS = new Set(["--signal", "--kill-after"]);
var TIMEOUT_LONG_FLAGS = new Set(["--preserve-status", "--foreground", "--verbose"]);
var SUDO_LONG_FLAGS = new Set([
  "--login",
  "--preserve-env",
  "--non-interactive",
  "--background",
  "--shell",
  "--stdin",
  "--set-home",
  "--edit",
  "--list",
  "--validate",
  "--remove-timestamp",
  "--reset-timestamp",
  "--askpass",
  "--bell",
  "--help",
  "--version"
]);
var SUDO_LONG_VALUE_OPTIONS = new Set([
  "--user",
  "--group",
  "--close-from",
  "--chdir",
  "--host",
  "--prompt",
  "--chroot",
  "--role",
  "--type",
  "--command-timeout",
  "--other-user",
  "--auth-type",
  "--login-class"
]);
var XARGS_LONG_VALUE_OPTIONS = new Set([
  "--arg-file",
  "--delimiter",
  "--max-args",
  "--max-procs",
  "--max-chars",
  "--process-slot-var"
]);
var XARGS_LONG_FLAGS = new Set([
  "--null",
  "--interactive",
  "--no-run-if-empty",
  "--verbose",
  "--exit",
  "--open-tty",
  "--show-limits",
  "--max-lines",
  "--eof",
  "--replace",
  "--help",
  "--version"
]);
function optionWords(arg, valueLetters, longValueOptions, longFlags) {
  if (arg.startsWith("--")) {
    if (arg.includes("=") || !longValueOptions || longFlags?.has(arg))
      return 1;
    if (longValueOptions.has(arg))
      return 2;
    return [...longValueOptions].some((o) => o.startsWith(arg) && arg.length > 2) ? 2 : 1;
  }
  for (let i = 1;i < arg.length; i++) {
    if (valueLetters.includes(arg[i]))
      return i === arg.length - 1 ? 2 : 1;
  }
  return 1;
}
function xargsCommand(args) {
  let i = 0;
  while (i < args.length && args[i].startsWith("-")) {
    const a = args[i];
    if (a === "--")
      return args.slice(i + 1);
    i += optionWords(a, "adEIJLnPRsS", XARGS_LONG_VALUE_OPTIONS, XARGS_LONG_FLAGS);
  }
  return args.slice(i);
}
var RUNS_RM = "runs rm";
function innerHardBlock(inner) {
  const steps = innerSteps(inner);
  if (steps === RUNS_VARIABLE)
    return RUNS_VARIABLE;
  for (const cmd of steps) {
    const reason = cmd.name === "rm" ? RUNS_RM : checkHardBlock(cmd);
    if (reason)
      return reason;
  }
  return null;
}
function innerSteps(inner, appended = false) {
  if (!inner)
    return [];
  const script = SHELLS.has(inner.name) ? shellScript(inner.name, inner.args) : null;
  if (!script)
    return [inner];
  const steps = [];
  for (const nested of extractCommands(script.text)) {
    if (nested.name.includes("$"))
      return RUNS_VARIABLE;
    const args = expandPositional(inner.name, nested.args, inner.args.slice(script.rest), appended);
    const step = args ? { ...nested, args } : nested;
    steps.push(inner.chdir !== undefined && step.chdir === undefined ? { ...step, chdir: inner.chdir } : step);
  }
  return steps;
}
var FILLED = "{}";
var FILLED_TAIL = [FILLED, FILLED, FILLED, FILLED];
var EACH_MATCH_DIR = "the directory of each match";
var EACH_SUBMODULE_DIR = "each submodule";
function execRuns(cmd) {
  if (cmd.name === "xargs") {
    const words = xargsCommand(cmd.args);
    const replace = xargsReplaceString(cmd.args);
    const max = replace === null ? xargsMaxArgs(cmd.args) : null;
    const tail = max === null ? FILLED_TAIL : FILLED_TAIL.slice(0, max);
    const filled = replace !== null ? words.map((w) => w.split(replace).join(FILLED)) : words.length ? [...words, ...tail] : [];
    return [{ via: "xargs", inner: innerCommand(filled, cmd), tail: replace === null && (max === null || max > FILLED_TAIL.length) }];
  }
  if (cmd.name === "git")
    return submoduleForeach(cmd);
  if (cmd.name !== "find")
    return [];
  const runs = [];
  for (let i = 0;i < cmd.args.length; i++) {
    if (!["-exec", "-execdir", "-ok", "-okdir"].includes(cmd.args[i]))
      continue;
    const end = cmd.args.findIndex((a, j) => j > i && (a === ";" || a === "+" && cmd.args[j - 1] === "{}"));
    const inner = innerCommand(cmd.args.slice(i + 1, end < 0 ? undefined : end), cmd);
    if (inner && cmd.args[i].endsWith("dir") && inner.chdir === undefined)
      inner.chdir = EACH_MATCH_DIR;
    runs.push({ via: `find ${cmd.args[i]}`, inner, tail: cmd.args[end] === "+" });
    if (end > i)
      i = end;
  }
  return runs;
}
function submoduleForeach(cmd) {
  let i = gitSubcommandIndex(cmd.args);
  if (cmd.args[i] !== "submodule")
    return [];
  for (i++;cmd.args[i]?.startsWith("-"); i++)
    ;
  if (cmd.args[i] !== "foreach")
    return [];
  for (i++;["--recursive", "--quiet", "-q", "--"].includes(cmd.args[i]); i++)
    ;
  const words = cmd.args.slice(i);
  if (!words.length)
    return [];
  return [{ via: "git submodule foreach", inner: { name: "sh", args: ["-c", words.join(" ")], raw: cmd.raw, env: [], chdir: EACH_SUBMODULE_DIR, hasInputRedirect: false } }];
}
function xargsMaxArgs(args) {
  let max = null;
  for (const [name, value] of parseOptions(args, XARGS_OPTIONS, true).options) {
    if (name === "max-args")
      max = /^[1-9]\d*$/.test(value ?? "") ? Number(value) : null;
    else if (name === "max-lines" || name === "L")
      max = null;
  }
  return max;
}
var XARGS_OPTIONS = {
  short: {
    0: "null",
    a: "arg-file",
    d: "delimiter",
    E: "E",
    e: "eof",
    I: "I",
    i: "replace",
    J: "J",
    L: "L",
    l: "max-lines",
    n: "max-args",
    o: "open-tty",
    P: "max-procs",
    p: "interactive",
    R: "R",
    r: "no-run-if-empty",
    S: "S",
    s: "max-chars",
    t: "verbose",
    x: "exit"
  },
  long: {
    ...valued("arg-file", "delimiter", "max-args", "max-procs", "max-chars", "process-slot-var", "E", "I", "J", "L", "R", "S"),
    ...attached("eof", "replace", "max-lines"),
    ...flags("null", "open-tty", "interactive", "no-run-if-empty", "show-limits", "verbose", "exit", "help", "version")
  }
};
function xargsReplaceString(args) {
  for (let i = 0;i < args.length && args[i].startsWith("-") && args[i] !== "--"; i += optionWords(args[i], "adEIJLnPRsS", XARGS_LONG_VALUE_OPTIONS, XARGS_LONG_FLAGS)) {
    const a = args[i];
    if (a.startsWith("--")) {
      const [name, value] = [a.slice(2).split("=")[0], a.includes("=") ? a.slice(a.indexOf("=") + 1) : ""];
      if (name.length > 1 && "replace".startsWith(name))
        return value || "{}";
      continue;
    }
    for (let k = 1;k < a.length; k++) {
      if (a[k] === "i")
        return a.slice(k + 1) || "{}";
      if (a[k] === "I" || a[k] === "J")
        return a.slice(k + 1) || args[i + 1] || "{}";
      if ("adELnPRsS".includes(a[k]))
        break;
    }
  }
  return null;
}
var RUNTIME_PROBES = [
  ["push", "--force"],
  ["clean"],
  ["alias.x", "!x"],
  ["--no-dry-run"],
  ["--force"],
  ["-f"],
  ["--delete"],
  ["-d"],
  ["--mirror"],
  ["--prune"],
  ["+main"],
  [":main"],
  ["destroy"],
  ["delete"],
  ["apply", "-auto-approve"],
  ["-auto-approve"],
  ["uninstall"],
  ["remove"],
  ["drain"],
  ["cordon"],
  ["rm"],
  ["rb"],
  ["rmi"],
  ["system", "prune"],
  ["volume", "rm"],
  ["s3", "rm"],
  ["ec2", "terminate-instances"],
  ["repo", "delete"],
  ["db", "reset"],
  ["pg:reset"],
  ["sites:delete"],
  ["projects:delete"],
  ["firestore:delete"],
  ["hosting:disable"],
  ["run", "--full-refresh"],
  ["--full-refresh"],
  ["if=/dev/zero"],
  ["FLUSHALL"],
  ["db.x.drop()"],
  ["x; DROP TABLE x"],
  ["-c", "x; DROP TABLE x"],
  ["sql", "-q", "DROP TABLE x"],
  ...[...new Set(Object.values(PLATFORM_DESTRUCTIVE).flatMap((verbs) => [...verbs]))].map((verb) => [verb])
];
var RUNTIME_FILLS = [...new Map(RUNTIME_PROBES.flatMap((probe) => probe.flatMap((_, i) => probe.slice(i).map((__, j) => probe.slice(i, i + j + 1)))).map((words) => [words.join("\x00"), words])).values()];
var RUNTIME_PROBE_WORDS = [...new Set(RUNTIME_PROBES.flat())];
function* runtimeFills(args, several) {
  for (let i = 0;i < args.length; i++) {
    if (args[i] === FILLED) {
      for (const fill of several ? RUNTIME_FILLS : RUNTIME_PROBE_WORDS.map((word) => [word])) {
        yield { args: [...args.slice(0, i), ...fill, ...args.slice(i + 1)], words: fill.join(" ") };
      }
    } else if (args[i].includes(FILLED)) {
      const [before, after] = [args[i].slice(0, args[i].indexOf(FILLED)), args[i].slice(args[i].lastIndexOf(FILLED) + FILLED.length)];
      for (const word of RUNTIME_PROBE_WORDS) {
        const around = word.length >= before.length + after.length && word.toLowerCase().startsWith(before.toLowerCase()) && word.toLowerCase().endsWith(after.toLowerCase());
        for (const filled of around ? [word, args[i].split(FILLED).join(word)] : [args[i].split(FILLED).join(word)]) {
          yield { args: [...args.slice(0, i), filled, ...args.slice(i + 1)], words: filled };
        }
      }
    }
  }
}
var holdsFilled = (cmd) => cmd.chdir === EACH_MATCH_DIR || [cmd.name, ...cmd.args, ...cmd.env ?? [], cmd.chdir ?? ""].some((w) => w.includes(FILLED));
function shellFileWords(shell) {
  const spec = SHELL_VALUE_OPTIONS[shell.name] ?? SHELL_VALUE_OPTIONS.bash;
  for (let i = 0;i < shell.args.length; i++) {
    const a = shell.args[i];
    if (a === "--")
      return shell.args.slice(0, i + 2);
    if (!/^[-+]/.test(a))
      return shell.args.slice(0, i + 1);
    if (a.startsWith("--") ? spec.long.has(a) : spec.short.includes(a[a.length - 1]))
      i++;
  }
  return shell.args;
}
function runtimeReach(step, several) {
  if (!holdsFilled(step))
    return null;
  if (step.name.includes(FILLED) || step.env?.some((e) => e.includes(FILLED)))
    return "takes the command it runs";
  if (step.name === "find" && step.args.some((a) => a.includes(FILLED)))
    return "takes find's expression";
  if (SHELLS.has(step.name) && !shellScript(step.name, step.args) && shellFileWords(step).some((a) => a.includes(FILLED))) {
    return `supplies ${step.name}'s script`;
  }
  if (checkGatedCommand(step))
    return null;
  for (const fill of runtimeFills(step.args, several)) {
    if (checkGatedCommand({ ...step, args: fill.args }))
      return `can fill in "${fill.words}" for ${step.name}`;
  }
  return null;
}
var EXEC_NESTING_MAX = 4;
function innerGatedSteps(cmd, depth = 0) {
  const gated = [];
  for (const { via, inner, tail } of execRuns(cmd)) {
    const steps = innerSteps(inner, tail);
    if (steps === RUNS_VARIABLE)
      continue;
    const moves = [];
    for (const step of steps) {
      if (DIRECTORY_CHANGERS.has(step.name)) {
        moves.push(step);
        continue;
      }
      const at = moves.length ? [...moves] : undefined;
      const reach = via === "git submodule foreach" ? null : runtimeReach(step, tail ?? false);
      if (reach) {
        gated.push({ step: { ...step, pos: undefined }, reason: `${via} ${reach} from ${via === "xargs" ? "its input" : "the files it matches"}, so what it runs can't be checked. Write it in the command.`, runtime: true });
        continue;
      }
      if (step.name === "xargs" || step.name === "find") {
        if (depth >= EXEC_NESTING_MAX) {
          gated.push({ step: { ...step, pos: undefined }, reason: `${via} nests xargs or find too deeply for the guard to follow. Run the inner command directly.` });
          continue;
        }
        gated.push(...innerGatedSteps(step, depth + 1).map((g) => ({ ...g, reason: `${via} runs ${g.reason}`, moves: [...moves, ...g.moves ?? []] })));
      }
      const hold = gatedHold(step);
      if (hold)
        gated.push({ step: { ...step, pos: undefined }, reason: `${via} runs a command that needs approval. ${hold.reason}`, code: hold.code, moves: at, runtime: holdsFilled(step) || at?.some(holdsFilled) });
    }
  }
  return gated;
}
var RUNS_VARIABLE = "Its shell script takes the command to run from a variable, so what it runs cannot be checked. Name the command in the script.";
function expandPositional(shell, words, positional, appended) {
  const fish = shell === "fish";
  const all = fish ? positional : positional.slice(1);
  const one = fish ? /\$argv\[(\d+)\]/g : /\$(\d)|\$\{(\d+)\}/g;
  let used = false;
  const out = words.flatMap((word) => {
    if (fish ? /^\$argv$/.test(word) : /^\$\{?[@*]\}?$/.test(word)) {
      used = true;
      return all;
    }
    return [word.replace(one, (_m, a, b) => {
      used = true;
      const n = Number(a ?? b);
      return positional[fish ? n - 1 : n] ?? (appended ? FILLED : "");
    })];
  });
  return used ? out : null;
}
var SHELL_VALUE_OPTIONS = {
  bash: { short: "oO", long: new Set(["--rcfile", "--init-file"]) },
  fish: {
    short: "CdDofp",
    long: new Set([
      "--init-command",
      "--debug",
      "--debug-output",
      "--debug-stack-frames",
      "--features",
      "--profile",
      "--profile-startup"
    ]),
    flags: new Set([
      "--interactive",
      "--login",
      "--no-config",
      "--no-execute",
      "--print-rusage-self",
      "--private",
      "--help",
      "--version"
    ])
  }
};
function shellScript(shell, args) {
  const values = SHELL_VALUE_OPTIONS[shell] ?? { short: "o", long: new Set };
  const atScript = (i) => {
    const at = args[i] === "--" ? i + 1 : i;
    return at < args.length ? { text: args[at], rest: at + 1 } : null;
  };
  let inline = false;
  for (let i = 0;i < args.length; i++) {
    const a = args[i];
    if (a === "--" || !/^[-+]/.test(a))
      return inline ? atScript(i) : null;
    if (a.startsWith("--")) {
      const [name, value] = a.split(/=(.*)/s);
      if (shell === "fish" && name.length > 2 && "--command".startsWith(name)) {
        return value !== undefined ? { text: value, rest: i + 1 } : atScript(i + 1);
      }
      i += optionWords(a, "", values.long, values.flags) - 1;
      continue;
    }
    const option = i;
    for (let k = 1;k < a.length; k++) {
      if (a[k] === "c" && a[0] === "-") {
        if (shell === "fish")
          return k < a.length - 1 ? { text: a.slice(k + 1), rest: i + 1 } : atScript(i + 1);
        inline = true;
        continue;
      }
      if (!values.short.includes(a[k]))
        continue;
      if (shell !== "fish")
        i++;
      else {
        if (k === a.length - 1)
          i = option + 1;
        break;
      }
    }
  }
  return null;
}
function commandLineOf(command) {
  if (typeof command === "string")
    return command;
  if (!command)
    return "";
  if (!Array.isArray(command) || command.some((word) => typeof word !== "string")) {
    throw new Error("BLOCKED: Command guard failed closed: `command` is not a string or an array of strings.");
  }
  const words = command;
  const shell = basename2(words[0] ?? "");
  const script = SHELLS.has(shell) ? shellScript(shell, words.slice(1)) : null;
  if (script && script.rest === words.length - 1)
    return script.text;
  return words.map((w) => /^[\w@%+=:,./-]+$/.test(w) ? w : `'${w.replace(/'/g, `'\\''`)}'`).join(" ");
}
function innerCommand(words, outer) {
  const [first, ...rest] = words;
  if (first === undefined)
    return null;
  const { name, args, env, chdir } = stripWrappers(first, rest);
  return { name, args, raw: outer.raw, env, ...chdir !== undefined ? { chdir } : {}, hasInputRedirect: false };
}
function extractCommands(command) {
  try {
    return commandsOf(parseShell(command), command);
  } catch (e) {
    if (!(e instanceof ShellParseError))
      return fallbackExtract(command);
    unreadScript ??= e;
    let unchecked = [];
    try {
      if (e.script)
        unchecked = commandsOf(e.script, command);
    } catch {}
    return [...unchecked, ...fallbackExtract(command)];
  }
}
function withSnowCommandFirst(cmd) {
  if (cmd.name !== "snow" || !cmd.args[0]?.startsWith("-"))
    return cmd;
  const eager = /^(?:--version|--info|--install-completion|--show-completion|--help|-h)$/;
  let i = 0;
  let config;
  while (i < cmd.args.length && cmd.args[i].startsWith("-")) {
    const a = cmd.args[i];
    if (eager.test(a))
      return cmd;
    if (a === "--config-file" && i + 1 < cmd.args.length) {
      config = cmd.args[i + 1];
      i += 2;
      continue;
    }
    if (a.startsWith("--config-file=")) {
      config = a.slice("--config-file=".length);
      i++;
      continue;
    }
    break;
  }
  if (config === undefined)
    return cmd;
  cmd.args = cmd.args.slice(i);
  cmd.snowConfigFile = config;
  return cmd;
}
function commandsOf(ast, command) {
  const nodes = walkCommandNodes(ast);
  const nested = [];
  const commands = nodes.map((node) => {
    if (node.__resolved)
      return node.__resolved;
    const resolved = resolveCommand(node);
    const cmd = resolved && withSnowCommandFirst(resolved);
    if (cmd && NESTED_COMMAND_NODES.has(node))
      nested.push([node, cmd]);
    return cmd;
  }).filter((c) => c !== null);
  traceSubstitutionPipes(nested, command);
  const script = scriptContextOf(ast, commands, command);
  script.ast = ast;
  for (const cmd of commands)
    cmd.script = script;
  return commands;
}
var TEXT_EMITTERS = new Set(["echo", "printf", "cat", "tee"]);
var SILENT_PROGRAMS = new Set(["sleep", "true", "false", ":"]);
function printsNothing(cmd, line) {
  if (!SILENT_PROGRAMS.has(cmd.name) || cmd.args.some((a) => a.startsWith("--")))
    return false;
  const name = cmd.name.replace(/[.*+?^${}()|[\]\\:]/g, "\\$&");
  if (new RegExp(`(?:^|[\\s;&|(){}])(?:function\\s+)?${name}\\s*\\(\\s*\\)|\\bfunction\\s+${name}(?:\\s|$)|\\b(?:alias|enable|hash)\\b`).test(line))
    return false;
  return cmd.name !== "sleep" || !/\bPATH\b/.test(line);
}
function catOperands(cmd) {
  const files = cmd.args.filter((a) => !a.startsWith("-"));
  return cmd.chdir ? files.map((f) => f.startsWith("/") ? f : join4(cmd.chdir, f)) : files;
}
function samePath(path) {
  return path.replace(/^(?:\.\/)+/, "");
}
function holdsVariable(cmd) {
  return [...cmd.args, ...(cmd.stdinExpanded ?? []).map((w) => w.plain)].some((t) => /[$`]/.test(t));
}
function emittedText(cmd) {
  const operands = cmd.args.filter((a) => !a.startsWith("-"));
  if (cmd.name === "cat" || cmd.name === "tee")
    return [...cmd.stdinTexts ?? []];
  if (cmd.name === "echo") {
    const text = operands.join(" ");
    return [...cmd.stdinTexts ?? [], text, ...text.includes("\\") ? [renderEscapes(text)] : []];
  }
  if (cmd.name !== "printf")
    return [...cmd.stdinTexts ?? [], operands.join(" ")];
  return [...cmd.stdinTexts ?? [], operands.join(" "), ...operands, renderPrintf(operands)];
}
var PRINTF_DIRECTIVE = /%(?:%|[-+ #0]*(?:\d+|\*)?(?:\.(?:\d+|\*))?[sbqdiouxXcfFeEgGaA])/g;
function renderPrintf(operands) {
  const [format = "", ...values] = operands;
  let out = "";
  let next = 0;
  do {
    out += format.replace(PRINTF_DIRECTIVE, (d) => d === "%%" ? "%" : values[next++] ?? "");
  } while (next > 0 && next < values.length && out.length < 1e5);
  return renderEscapes(out);
}
function renderEscapes(text) {
  return text.replace(/\\n/g, `
`).replace(/\\t/g, "\t");
}
function childShellEnds(node, end, out = new Map) {
  if (Array.isArray(node)) {
    for (const item of node)
      childShellEnds(item, end, out);
    return out;
  }
  if (!node || typeof node !== "object")
    return out;
  if (node.type === "Command") {
    if (end !== undefined && typeof node.pos === "number")
      out.set(node.pos, end);
    return out;
  }
  if (node.type === "Pipeline" && Array.isArray(node.commands) && node.commands.length > 1) {
    for (const stage of node.commands)
      childShellEnds(stage, typeof stage?.end === "number" ? stage.end : end, out);
    return out;
  }
  const inner = node.type === "Subshell" && typeof node.end === "number" ? node.end : end;
  for (const key of ["commands", "command", "body", "clause", "then", "else"])
    childShellEnds(node[key], inner, out);
  if (Array.isArray(node.items))
    for (const item of node.items)
      childShellEnds(item?.body, inner, out);
  return out;
}
function scriptContextOf(ast, commands, command) {
  const byPos = new Map;
  for (const c of commands)
    if (c.pos !== undefined)
      byPos.set(c.pos, c);
  const pipedInto = new Map;
  const links = new Map;
  let chains = 0;
  const pipeline = (node) => node?.type === "Pipeline" ? node.commands || [] : [node];
  const stageCommands = (node) => walkCommandNodes(node).map((n) => typeof n.pos === "number" ? byPos.get(n.pos) : undefined).filter((c) => !!c);
  const visitLink = (node, chain, index, operators, depth) => {
    const stages = pipeline(node?.type === "Statement" ? node.command : node);
    stages.forEach((stage, i) => {
      if (stage?.type === "Command" && typeof stage.pos === "number") {
        links.set(stage.pos, { chain, index, operators });
      } else {
        visitCompound(stage, depth);
      }
      if (i === 0)
        return;
      const input = { texts: [], catFiles: [], from: [], textFrom: [], emitters: [] };
      for (const up of stageCommands(stages[i - 1])) {
        if (!TEXT_EMITTERS.has(up.name) && !up.stdoutFiles?.length && !printsNothing(up, command))
          (input.opaque ??= []).push(up.name);
        if (!TEXT_EMITTERS.has(up.name) || up.stdoutFiles?.length)
          continue;
        const fed = up.pos === undefined ? undefined : pipedInto.get(up.pos);
        input.texts.push(...emittedText(up));
        if (holdsVariable(up))
          input.emitters.push(up);
        if (up.name === "cat")
          input.catFiles.push(...catOperands(up));
        if (fed)
          (up.name === "cat" || up.name === "tee" ? input.from : input.textFrom).push(fed);
      }
      for (const down of stageCommands(stage)) {
        if (down.pos === undefined)
          continue;
        const inner = pipedInto.get(down.pos);
        pipedInto.set(down.pos, inner ? { texts: [], catFiles: [], from: [inner, input] } : input);
      }
    });
  };
  const visit = (node, depth) => {
    if (!node)
      return;
    if (node.type === "Statement")
      return visit(node.command, depth);
    if (node.type === "Script" || node.type === "CompoundList")
      return (node.commands || []).forEach((c) => visit(c, depth));
    const chain = chains++;
    if (node.type === "AndOr") {
      (node.commands || []).forEach((link, i) => visitLink(link, chain, i, node.operators || [], depth));
    } else {
      visitLink(node, chain, 0, [], depth);
    }
  };
  const visitCompound = (node, depth) => {
    if (!node || node.type === "Command" || depth >= PIPE_NESTING_MAX)
      return;
    for (const child of [node.clause, node.then, node.else, node.body, node.command])
      visit(child, depth + 1);
    for (const item of node.items || [])
      visit(item?.body, depth + 1);
  };
  visit(ast, 0);
  const writes = [];
  for (const cmd of commands) {
    if (!TEXT_EMITTERS.has(cmd.name))
      continue;
    const operands = cmd.name === "cat" ? catOperands(cmd) : cmd.args.filter((a) => !a.startsWith("-"));
    const fed = (cmd.name === "tee" || cmd.name === "cat") && cmd.pos !== undefined ? pipedInto.get(cmd.pos) : undefined;
    const input = {
      texts: emittedText(cmd),
      ...holdsVariable(cmd) ? { emitters: [cmd] } : {},
      catFiles: cmd.name === "cat" ? operands : [],
      ...fed ? { from: [fed] } : {}
    };
    for (const target of [...cmd.stdoutFiles ?? [], ...cmd.name === "tee" ? operands : []]) {
      writes.push({ writer: cmd, target, input });
    }
  }
  const replaced = commands.flatMap((cmd) => {
    const redirected = TEXT_EMITTERS.has(cmd.name) ? [] : (cmd.stdoutFiles ?? []).map((target) => ({ writer: cmd, target }));
    if (cmd.name !== "cp" && cmd.name !== "mv")
      return redirected;
    const into = lastFlag(cmd.args, ["-t", "--target-directory"]);
    const sources = cmd.args.filter((a) => !a.startsWith("-") && a !== into);
    const target = into ?? sources.pop();
    if (target === undefined)
      return redirected;
    return [...redirected, { writer: cmd, target }, ...sources.map((s) => basename2(s)).map((name) => /[*?\]}$`]/.test(name) ? { writer: cmd, target, below: name.replace(/^.*[*?\]}$`]\w*/, "") } : { writer: cmd, target: join4(target, name), below: "" })];
  });
  const childEnds = childShellEnds(ast);
  const cds = commands.filter((c) => c.name === "cd" || c.name === "pushd" || c.name === "popd").map((c) => ({
    pos: c.pos ?? -1,
    ...c.pos !== undefined && childEnds.has(c.pos) ? { scopeEnd: childEnds.get(c.pos) } : {},
    target: (c.name === "cd" || c.name === "pushd") && c.args.length === 1 && !/^(?:-|[+-]\d+)$/.test(c.args[0]) ? c.args[0] : undefined
  }));
  return { writes, replaced, pipedInto, cds, links, command };
}
function fallbackExtract(command) {
  return command.split(/(?:;|&&|\|\||\||\n)\s*/).map((s) => s.trim()).filter(Boolean).map((seg) => {
    const env = [];
    let rest = seg;
    let assignment;
    while (assignment = rest.match(/^(\w+=\S*)\s+/)) {
      env.push(assignment[1]);
      rest = rest.slice(assignment[0].length);
    }
    const normalized = normalizeCommandFallback(rest);
    const parts = normalized.split(/\s+/);
    return {
      name: commandName(parts[0] || ""),
      args: parts.slice(1),
      raw: seg,
      env,
      hasInputRedirect: /<<<?\s/.test(seg)
    };
  });
}
function normalizeCommandFallback(s) {
  let prev = "";
  let curr = s;
  while (prev !== curr) {
    prev = curr;
    curr = curr.replace(/^sudo\s+/, "").replace(/^env(?:\s+(?:-\S+|\w+=\S+))*\s+/, "").replace(/^(?:command|builtin)\s+/, "").replace(/^\/(?:usr\/(?:local\/)?)?bin\//, "").replace(/^(?:nohup|time)\s+/, "").replace(/^nice(?:\s+-n\s+\S+)?\s+/, "").replace(/^(?:timeout|gtimeout)\s+\S+\s+/, "");
  }
  return curr;
}
var EXACT_VARIABLE_REFERENCE = /^\$(?:([A-Za-z_][A-Za-z0-9_]*)|\{([A-Za-z_][A-Za-z0-9_]*)\})$/;
var SAFE_MKTEMP_SENTINEL = "/tmp/.bootstrap-mktemp-provenance";
function collectAssignmentNodes(node, out, seen = new WeakSet) {
  if (!node || typeof node !== "object")
    return;
  if (seen.has(node))
    return;
  seen.add(node);
  if (Array.isArray(node)) {
    for (const child of node)
      collectAssignmentNodes(child, out, seen);
    return;
  }
  const record = node;
  if (record.type === "Assignment")
    out.push(node);
  for (const child of Object.values(record)) {
    collectAssignmentNodes(child, out, seen);
  }
}
function isZeroArgumentMktempAssignment(assignment) {
  let parts = assignment?.value?.parts;
  if (!Array.isArray(parts) || parts.length !== 1)
    return false;
  if (parts[0]?.type === "DoubleQuoted")
    parts = parts[0].parts;
  if (!Array.isArray(parts) || parts.length !== 1)
    return false;
  const expansion = parts[0];
  if (expansion?.type !== "CommandExpansion")
    return false;
  const nodes = walkCommandNodes(expansion.script);
  if (nodes.length !== 1 || (nodes[0].prefix || []).length !== 0)
    return false;
  const resolved = resolveCommand(nodes[0]);
  return resolved?.name === "mktemp" && resolved.args.length === 0;
}
function hasPotentialVariableMutation(fragment, variable) {
  const escaped = variable.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return [
    new RegExp(`\\b(?:export|declare|typeset|local|readonly)\\b[^\\n;]*\\b${escaped}\\s*=`),
    new RegExp(`\\b(?:unset|read|readarray|mapfile)\\b[^\\n;]*\\b${escaped}\\b`),
    new RegExp(`\\bprintf\\b[^\\n;]*\\s-v\\s+${escaped}\\b`),
    new RegExp(`\\bfor\\s+${escaped}\\b`),
    new RegExp(`\\$\\{${escaped}(?::?=)`),
    /(?=[s.])(?<=^|[;&|]\s*|\n\s*)(?:source|\.)\s+/m
  ].some((rx) => rx.test(fragment));
}
function findEphemeralMktempVariables(command) {
  const result = new Map;
  try {
    const ast = parseShell(command);
    const tmpDir = process.env.TMPDIR || "/tmp";
    if (!isSafePath(tmpDir))
      return result;
    const topLevelCommands = (ast.commands || []).map((entry) => entry?.type === "Statement" ? entry.command : entry).filter((node) => node?.type === "Command");
    const safeAssignments = new Set;
    for (const node of topLevelCommands) {
      const prefix = node.prefix || [];
      if (!node.name && prefix.length === 1 && (node.suffix || []).length === 0 && (node.redirects || []).length === 0 && prefix[0]?.type === "Assignment" && isZeroArgumentMktempAssignment(prefix[0])) {
        safeAssignments.add(prefix[0]);
      }
    }
    const assignments = [];
    collectAssignmentNodes(ast, assignments);
    assignments.sort((a, b) => (a.pos ?? -1) - (b.pos ?? -1));
    for (const node of topLevelCommands) {
      const resolved = resolveCommand(node);
      if (resolved?.name !== "rm" || typeof resolved.pos !== "number")
        continue;
      const proven = new Set;
      for (const arg of resolved.args) {
        const match = arg.match(EXACT_VARIABLE_REFERENCE);
        const variable = match?.[1] || match?.[2];
        if (!variable)
          continue;
        const latest = assignments.filter((a) => a.name === variable && typeof a.pos === "number" && a.pos < resolved.pos).at(-1);
        if (!latest || !safeAssignments.has(latest))
          continue;
        if (/\bTMPDIR\s*=/.test(command.slice(0, latest.pos)))
          continue;
        const between = command.slice(latest.end ?? latest.pos, resolved.pos);
        if (hasPotentialVariableMutation(between, variable))
          continue;
        proven.add(variable);
      }
      if (proven.size > 0)
        result.set(resolved.pos, proven);
    }
  } catch {}
  return result;
}
function resolveEphemeralRmArgs(cmd, proven) {
  if (proven.size === 0)
    return cmd;
  return {
    ...cmd,
    args: cmd.args.map((arg) => {
      const match = arg.match(EXACT_VARIABLE_REFERENCE);
      const variable = match?.[1] || match?.[2];
      return variable && proven.has(variable) ? SAFE_MKTEMP_SENTINEL : arg;
    })
  };
}
var LAB_INSTRUCTIONS_PROFILE = "lab";
var LAB_SCOPE_FILE_ENV = "BOOTSTRAP_LAB_SCOPE_FILE";
var LAB_SCOPE_FILE = "lab-scope.local.json";
var GITHUB_OWNER_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;
var GITHUB_REPO_RE = /^[A-Za-z0-9._-]{1,100}$/;
var GITHUB_REMOTE_PREFIX = "(?:(?:https?|ssh|git|git\\+ssh):\\/\\/(?:[^\\s/@]+@)?(?:ssh\\.)?github\\.com(?::\\d+)?\\/|[A-Za-z0-9_.-]+@(?:ssh\\.)?github\\.com:)";
function parseLabScope(text) {
  let raw;
  try {
    raw = JSON.parse(text);
  } catch {
    return null;
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw))
    return null;
  const { org, extraRepos = [] } = raw;
  if (typeof org !== "string" || !GITHUB_OWNER_RE.test(org))
    return null;
  if (!Array.isArray(extraRepos))
    return null;
  if (!extraRepos.every((r) => typeof r === "string" && GITHUB_REPO_RE.test(r)))
    return null;
  return { org, extraRepos };
}
function deploymentFilePath(fileName, envVar) {
  const explicit = process.env[envVar];
  if (explicit !== undefined)
    return explicit || null;
  let repoRoot = null;
  try {
    repoRoot = fileURLToPath2(new URL(`../../../../${fileName}`, import.meta.url));
  } catch {
    repoRoot = null;
  }
  const installedFrom = GUARD_ROOTS.roots.map((root) => join4(root, fileName));
  for (const candidate of [repoRoot, `/workspace/plugins/bootstrap/${fileName}`, ...installedFrom]) {
    if (candidate && mayExist(candidate))
      return candidate;
  }
  return GUARD_ROOTS.unread === undefined ? null : join4(fileURLToPath2(import.meta.url), fileName);
}
function mayExist(path) {
  try {
    statSync3(path);
    return true;
  } catch (e) {
    const code = e?.code;
    return code !== "ENOENT" && code !== "ENOTDIR";
  }
}
function readDeploymentFile(file) {
  if (!file)
    return null;
  try {
    return readFileSync3(file, "utf-8");
  } catch (e) {
    return e?.code === "ENOENT" ? null : "unreadable";
  }
}
function labScopePath() {
  return deploymentFilePath(LAB_SCOPE_FILE, LAB_SCOPE_FILE_ENV);
}
function escapeRegexLiteral(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
var labScopeCache = null;
function currentLabScope() {
  const file = labScopePath();
  let key = "none";
  let text = null;
  if (file) {
    try {
      text = readFileSync3(file, "utf-8");
      key = `${file}\x00${text}`;
    } catch {
      key = `${file}\x00unreadable`;
      text = null;
    }
  }
  if (labScopeCache?.key === key)
    return labScopeCache.compiled;
  const scope = text === null ? null : parseLabScope(text);
  const extra = scope ? scope.extraRepos.map((r) => `|${escapeRegexLiteral(r)}`).join("") : "";
  const repoName = `(?:LAB-[A-Z0-9-]+${extra})`;
  const org = scope ? escapeRegexLiteral(scope.org) : null;
  const compiled = {
    repoRef: org ? new RegExp(`^(?:${GITHUB_REMOTE_PREFIX})?(${org})\\/(${repoName})(?:\\.git)?\\/?$`, "i") : null,
    worktreeSegment: new RegExp(`(?:^|\\/)worktrees\\/${repoName}(?:\\/|$)`, "i"),
    ghDeletable: org ? new RegExp(`^(${org})\\/(LAB-[A-Z0-9-]+)$`, "i") : null
  };
  labScopeCache = { key, compiled };
  return compiled;
}
function isLabSession() {
  return process.env.NANOCLAW_INSTRUCTIONS_PROFILE === LAB_INSTRUCTIONS_PROFILE;
}
function labRepoRefName(value) {
  if (!value)
    return null;
  const { repoRef } = currentLabScope();
  const m = repoRef?.exec(value);
  return m ? `${m[1]}/${m[2]}` : null;
}
function isLabRepoRef(value) {
  return labRepoRefName(value) !== null;
}
function isLabWorktreePath(p) {
  if (!p)
    return false;
  return currentLabScope().worktreeSegment.test(normalizePath(p));
}
function currentWorkingDir() {
  try {
    return process.cwd();
  } catch {
    return "";
  }
}
var GIT_GLOBAL_VALUE_OPTS = new Set(["-C", "-c", "--config-env", "--git-dir", "--work-tree", "--namespace", "--exec-path", "--attr-source", "--super-prefix", "--shallow-file"]);
var GIT_INSTALLED_COMMANDS = ["subtree", "sh-prompt", "sh-i18n--envsubst"];
var GIT_COMMANDS = new Set([
  "add",
  "am",
  "annotate",
  "apply",
  "archive",
  "bisect",
  "blame",
  "branch",
  "bugreport",
  "bundle",
  "cat-file",
  "check-attr",
  "check-ignore",
  "check-mailmap",
  "check-ref-format",
  "checkout",
  "checkout--worker",
  "checkout-index",
  "cherry",
  "cherry-pick",
  "clean",
  "clone",
  "column",
  "commit",
  "commit-graph",
  "commit-tree",
  "config",
  "count-objects",
  "credential",
  "credential-cache",
  "credential-cache--daemon",
  "credential-store",
  "daemon",
  "describe",
  "diagnose",
  "diff",
  "diff-files",
  "diff-index",
  "diff-tree",
  "difftool",
  "difftool--helper",
  "fast-export",
  "fast-import",
  "fetch",
  "fetch-pack",
  "filter-branch",
  "fmt-merge-msg",
  "for-each-ref",
  "for-each-repo",
  "format-patch",
  "fsck",
  "fsck-objects",
  "fsmonitor--daemon",
  "gc",
  "get-tar-commit-id",
  "grep",
  "hash-object",
  "help",
  "hook",
  "http-backend",
  "http-fetch",
  "http-push",
  "imap-send",
  "index-pack",
  "init",
  "init-db",
  "instaweb",
  "interpret-trailers",
  "log",
  "ls-files",
  "ls-remote",
  "ls-tree",
  "mailinfo",
  "mailsplit",
  "maintenance",
  "merge",
  "merge-base",
  "merge-file",
  "merge-index",
  "merge-octopus",
  "merge-one-file",
  "merge-ours",
  "merge-recursive",
  "merge-recursive-ours",
  "merge-recursive-theirs",
  "merge-resolve",
  "merge-subtree",
  "merge-tree",
  "mergetool",
  "mergetool--lib",
  "mktag",
  "mktree",
  "multi-pack-index",
  "mv",
  "name-rev",
  "notes",
  "pack-objects",
  "pack-redundant",
  "pack-refs",
  "patch-id",
  "pickaxe",
  "prune",
  "prune-packed",
  "pull",
  "push",
  "quiltimport",
  "range-diff",
  "read-tree",
  "rebase",
  "receive-pack",
  "reflog",
  "remote",
  "remote-ext",
  "remote-fd",
  "repack",
  "replace",
  "request-pull",
  "rerere",
  "reset",
  "restore",
  "rev-list",
  "rev-parse",
  "revert",
  "rm",
  "send-pack",
  "sh-i18n",
  "sh-setup",
  "shell",
  "shortlog",
  "show",
  "show-branch",
  "show-index",
  "show-ref",
  "sparse-checkout",
  "stage",
  "stash",
  "status",
  "stripspace",
  "submodule",
  "submodule--helper",
  "switch",
  "symbolic-ref",
  "tag",
  "unpack-file",
  "unpack-objects",
  "update-index",
  "update-ref",
  "update-server-info",
  "upload-archive",
  "upload-archive--writer",
  "upload-pack",
  "var",
  "verify-commit",
  "verify-pack",
  "verify-tag",
  "version",
  "web--browse",
  "whatchanged",
  "worktree",
  "write-tree",
  ...GIT_INSTALLED_COMMANDS
]);
var REPO_URL_RE = /^(?:(?:https?|ssh|git|git\+ssh|file):\/\/|[A-Za-z0-9_.-]+@[A-Za-z0-9_.-]+:)/;
var ORG_REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+(?:\.git)?$/;
function gitSubcommandIndex(args) {
  let i = 0;
  while (i < args.length) {
    if (GIT_GLOBAL_VALUE_OPTS.has(args[i])) {
      i += 2;
      continue;
    }
    if (args[i].startsWith("-")) {
      i += 1;
      continue;
    }
    break;
  }
  return Math.min(i, args.length);
}
function gitGlobalOptions(args) {
  const options = [];
  for (let i = 0;i < gitSubcommandIndex(args); i++) {
    options.push(args[i]);
    if (GIT_GLOBAL_VALUE_OPTS.has(args[i]))
      i++;
  }
  return options;
}
var GIT_PRINT_OPTIONS = new Set(["--help", "-h", "--version", "-v", "--html-path", "--man-path", "--info-path", "--exec-path"]);
function gitOnlyPrints(args) {
  const sub = gitSubcommandIndex(args);
  return args[sub + 1] === "--help" || args[sub + 1] === "-h" && GIT_COMMANDS.has(args[sub] ?? "") || gitGlobalOptions(args).some((a) => GIT_PRINT_OPTIONS.has(a) || a.startsWith("--list-cmds="));
}
function gitLocationEnv(cmd, name, line) {
  const own = (cmd.env ?? []).findLast((e) => e.startsWith(`${name}=`));
  if (own !== undefined)
    return own.slice(name.length + 1);
  return new RegExp(`\\b${name}\\b`).test(line.replace(/['"\\]/g, "")) ? null : undefined;
}
function gitConfigDestinations(cmd, cwd, line) {
  const path = (base, word) => {
    const value = word === undefined ? null : provableWord(word, cmd, cmd.pos ?? -1);
    return value === null || value.split("/").includes("..") ? null : physicalPath2(pathResolve2(base, value));
  };
  if (gitLocationEnv(cmd, "GIT_COMMON_DIR", line) !== undefined)
    return null;
  const at = gitSubcommandIndex(cmd.args);
  let dir = physicalPath2(cwd);
  let gitDir = gitLocationEnv(cmd, "GIT_DIR", line);
  for (let i = 0;i < at && dir !== null; i++) {
    const a = cmd.args[i];
    if (unresolvedWord(a))
      return null;
    if (a === "-C")
      dir = path(dir, cmd.args[++i]);
    else if (a === "--git-dir")
      gitDir = cmd.args[++i];
    else if (a.startsWith("--git-dir="))
      gitDir = a.slice("--git-dir=".length);
    else if (a === "--bare")
      return null;
    else if (GIT_GLOBAL_VALUE_OPTS.has(a) && unresolvedWord(cmd.args[++i] ?? ""))
      return null;
  }
  if (dir === null || !isDirectory(dir))
    return null;
  if (cmd.args[at] === "clone") {
    const { options, optionNames, operands } = parseOptions(cmd.args.slice(at + 1), GIT_CLONE_OPTIONS);
    if (gitConfigOptionUnknown({ optionNames, operands }) || options.some(([, value]) => value !== undefined && unresolvedWord(value)))
      return null;
    const bare = options.some(([name]) => name === "bare" || name === "mirror");
    const name = operands[1] ?? (operands[0] === undefined ? undefined : cloneDirectoryName(operands[0], bare));
    const target = name === undefined ? null : path(dir, name);
    if (target === null || !isDirectory(dirname4(target)))
      return null;
    const files = [target];
    for (const [option, value] of options) {
      if (option !== "separate-git-dir")
        continue;
      const gitDir = path(dir, value);
      if (gitDir === null)
        return null;
      files.push(gitDir);
    }
    return { files, dir };
  }
  if (cmd.args[at] === "config") {
    const parsed = parseGitConfig(cmd.args.slice(at + 1));
    if (gitConfigOptionUnknown(parsed))
      return null;
    let file;
    for (const [name, value] of parsed.options) {
      if (name === "global" || name === "system" || name === "blob")
        return null;
      if (name !== "file" && value !== undefined && unresolvedWord(value))
        return null;
      if (name === "file" || name === "no-file")
        file = value;
    }
    file ??= gitLocationEnv(cmd, "GIT_CONFIG", line);
    if (file !== undefined) {
      const target = file === null ? null : path(dir, file);
      return target === null || !isDirectory(dirname4(target)) ? null : { files: [target], dir };
    }
  }
  if (gitDir === null)
    return null;
  let dirs;
  try {
    const named = gitDir === undefined ? undefined : path(dir, gitDir);
    dirs = named === undefined ? gitDirsOf(dir) : named === null ? null : gitDirsAt(named);
  } catch {
    dirs = null;
  }
  return dirs && { files: [dirs.gitDir, dirs.commonDir], dir };
}
function cloneDirectoryName(source, bare) {
  const trimmed = source.replace(/\/+$/, "").replace(/\/?\.git$/, "").replace(/\/+$/, "");
  const name = trimmed.slice(Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf(":")) + 1).replace(/\.bundle$/, "");
  return name === "" ? undefined : bare ? `${name}.git` : name;
}
function isDirectory(path) {
  try {
    return statSync3(path).isDirectory();
  } catch {
    return false;
  }
}
var PATH_WRITERS = new Set(["mkdir", "ln", "mv", "cp", "rsync", "tar", "unzip", "install", "touch", "truncate", "tee", "dd", "sed", "trash", "rm", "rmdir", "unlink"]);
var GIT_PATH_WRITERS = new Set(["worktree", "init", "clone", "submodule"]);
function lineWrites(line, depth = 0, self) {
  const written = [];
  let steps;
  try {
    steps = extractCommands(line);
    written.push(...lineRedirectWrites(line, steps[0]?.script?.ast).map((w) => w.target).filter((t) => !DISCARD_TARGETS.has(t)));
  } catch {
    return null;
  }
  for (const step of steps) {
    if (self && step.pos !== undefined && step.pos === self.pos && step.name === self.name)
      continue;
    const more = stepWrites(step, depth);
    if (more === null)
      return null;
    written.push(...more);
  }
  return written.every((t) => t.startsWith("/") && !unresolvedWord(t)) ? written : null;
}
function stepWrites(step, depth) {
  if (step.name === "patch" || step.name === "git" && GIT_PATH_WRITERS.has(step.args[gitSubcommandIndex(step.args)] ?? ""))
    return null;
  const writes = PATH_WRITERS.has(step.name) && (step.name !== "sed" || step.args.some((a) => /^(?:-[a-zA-Z]*i|--in-place)/.test(a)));
  const written = !writes ? [] : step.args.flatMap((a) => a.startsWith("-") ? (/^--[^=]+=(.+)$/.exec(a) ?? /^-[a-zA-Z]*?[tCdf](.+)$/.exec(a))?.slice(1) ?? [] : [a.replace(/^(?:if|of)=/, "")]);
  for (const { inner } of execRuns(step)) {
    if (!inner)
      continue;
    if (depth >= EXEC_NESTING_MAX)
      return null;
    const script = SHELLS.has(inner.name) ? shellScript(inner.name, inner.args) : null;
    const more = script ? lineWrites(script.text, depth + 1) : SHELLS.has(inner.name) ? null : stepWrites(inner, depth + 1);
    if (more === null)
      return null;
    written.push(...more);
  }
  return written;
}
function movesConfigWrite(t, p) {
  if (t.split("/").includes(".."))
    return true;
  const within = (a, b) => a === b || a.startsWith(b.endsWith("/") ? b : `${b}/`);
  return [pathResolve2(t), physicalPath2(t)].some((w) => {
    if (within(p, w) || within(w, p))
      return true;
    for (let a = p;; a = dirname4(a)) {
      if (within(w, join4(a, ".git")))
        return true;
      if (a === dirname4(a))
        return false;
    }
  });
}
function gitMovesExecPath(cmd) {
  return gitGlobalOptions(cmd.args).some((a) => a.startsWith("--exec-path=")) || !!cmd.env?.some((e) => e.startsWith("GIT_EXEC_PATH="));
}
function gitAlias(cmd) {
  const sub = cmd.args[gitSubcommandIndex(cmd.args)];
  return sub === undefined || /[$`]/.test(sub) || GIT_COMMANDS.has(sub) || gitOnlyPrints(cmd.args) ? null : sub;
}
var GIT_RISKY_CONFIG_KEY_RE = /^(?:alias\..+|remote\..+\.(?:mirror|push)|core\.(?:sshcommand|pager))$/i;
var GIT_PAGER_RUNS_NOTHING = /^core\.pager=(?:cat)?$/i;
var GIT_RISKY_CONFIG_SECTION_RE = /^(?:alias|remote(?:\..+)?|core)$/i;
var GIT_EXEC_PATH_MOVED = "git with its exec path moved runs whatever that directory holds in place of its own commands, or an alias where one is missing. Run git with its installed exec path.";
var GIT_NOT_OWN_COMMAND = "is not one of git's own commands, so git runs it as an alias";
var GIT_PROGRAMS = new Set(["lfs", "filter-repo", "remote-http", "remote-https", "remote-ftp", "remote-ftps"]);
var GIT_SLIPS = new Map([
  ["git", "`git git` repeats the word git, so git looks for an alias or git-git program named git; with none, it errors. Drop the extra `git` and run the command you meant."],
  ["rg", "`git rg` is not a git command. Search with `git grep`, or run `rg` on its own."]
]);
var GIT_RISKY_CONFIG = "This sets git config (an alias, a remote's mirror or push refspecs, core.sshCommand or core.pager) that makes a later, ordinary-looking git command run something else: any command, a mirror push or a force-push. Get approval, or run the command it stands for directly.";
function gitSetsRiskyConfig(cmd) {
  if (cmd.name === "git" && gitOnlyPrints(cmd.args))
    return false;
  if (envSetsGitConfig(cmd.env ?? [], GIT_RISKY_CONFIG_KEY_RE))
    return true;
  if (cmd.name !== "git")
    return false;
  const risky = configKeyIs(GIT_RISKY_CONFIG_KEY_RE);
  const sets = (a, fromEnv) => risky(a) && (fromEnv || !GIT_PAGER_RUNS_NOTHING.test(a));
  if (gitOptionsSetConfig(cmd.args, sets))
    return true;
  const i = gitSubcommandIndex(cmd.args);
  const rest = cmd.args.slice(i + 1);
  switch (cmd.args[i]) {
    case "config":
      return gitConfigWrites(rest, GIT_RISKY_CONFIG_KEY_RE, GIT_RISKY_CONFIG_SECTION_RE, false);
    case "remote": {
      const verb = rest.findIndex((a) => !a.startsWith("-"));
      return rest[verb] === "add" && parseOptions(rest.slice(verb + 1), GIT_REMOTE_ADD_OPTIONS).options.some(([n]) => n === "mirror");
    }
    case "clone":
      return parseOptions(rest, GIT_CLONE_OPTIONS).options.some(([n]) => n === "mirror") || gitCloneConfig(rest).some((value) => sets(value, false));
    default:
      return false;
  }
}
var PARALLEL_OPTIONS = {
  getoptLong: true,
  short: {
    "0": "null",
    B: "B",
    C: "col-sep",
    D: "debug",
    E: "E",
    H: "H",
    I: "I",
    J: "profile",
    L: "L",
    M: "controlmaster",
    N: "max-replace-args",
    P: "max-procs",
    S: "sshlogin",
    T: "T",
    U: "U",
    V: "version",
    W: "W",
    X: "X",
    Y: "Y",
    a: "arg-file",
    d: "delimiter",
    e: "eof",
    g: "g",
    h: "help",
    i: "replace",
    j: "max-procs",
    k: "keep-order",
    l: "max-lines",
    m: "m",
    n: "max-args",
    o: "open-tty",
    p: "interactive",
    q: "quote",
    r: "no-run-if-empty",
    s: "max-chars",
    t: "verbose",
    u: "ungroup",
    v: "v",
    x: "exit"
  },
  long: {
    ...valued("debug", "sql", "sql-master", "sqlmaster", "sql-worker", "sqlworker", "sql-and-worker", "sqlandworker", "joblog", "jl", "results", "result", "res", "parens", "rpl", "I", "extensionreplace", "er", "U", "basenamereplace", "bnr", "dirnamereplace", "dnr", "basenameextensionreplace", "bner", "seqreplace", "slotreplace", "delay", "ssh-delay", "sshdelay", "load", "nice", "tag-string", "tagstring", "ctag-string", "ctagstring", "sshlogin", "sshloginfile", "slf", "ssh", "transfer-file", "transferfile", "transfer-files", "transferfiles", "tf", "return", "trc", "basefile", "bf", "template", "tmpl", "B", "work-dir", "workdir", "wd", "W", "rsync-opts", "rsyncopts", "tmpdir", "tempdir", "use-compress-program", "compress-program", "usecompressprogram", "compressprogram", "use-decompress-program", "decompress-program", "usedecompressprogram", "decompressprogram", "H", "total-jobs", "totaljobs", "total", "arg-sep", "argsep", "arg-file-sep", "argfilesep", "trim", "env", "profile", "linkinputsource", "xapplyinputsource", "halt-on-error", "haltonerror", "halt", "limit", "memfree", "memsuspend", "retries", "timeout", "term-seq", "termseq", "max-procs", "maxprocs", "jobs", "delimiter", "max-chars", "maxchars", "arg-file", "argfile", "E", "process-slot-var", "processslotvar", "max-args", "maxargs", "max-replace-args", "maxreplaceargs", "col-sep", "colsep", "L", "min-version", "minversion", "semaphore-timeout", "semaphoretimeout", "st", "semaphore-name", "semaphorename", "id", "recstart", "recend", "block-size", "blocksize", "block", "block-timeout", "blocktimeout", "bt", "header", "shard", "bin", "group-by", "groupby", "filter", "_parset", "shell-completion", "shellcompletion", "_test"),
    ...attached("replace", "eof", "max-lines", "maxlines"),
    ...flags("xargs", "m", "X", "v", "resume", "resume-failed", "resumefailed", "retry-failed", "retryfailed", "silent", "keep-order", "keeporder", "no-keep-order", "nokeeporder", "nok", "no-k", "group", "g", "ungroup", "latest-line", "latestline", "ll", "line-buffer", "line-buffered", "linebuffer", "linebuffered", "lb", "tmux", "tmux-pane", "tmuxpane", "null", "quote", "plus", "noswap", "max-line-length-allowed", "maxlinelengthallowed", "number-of-cpus", "numberofcpus", "number-of-sockets", "numberofsockets", "number-of-cores", "numberofcores", "number-of-threads", "numberofthreads", "use-sockets-instead-of-threads", "usesocketsinsteadofthreads", "use-cores-instead-of-threads", "usecoresinsteadofthreads", "use-cpus-instead-of-cores", "usecpusinsteadofcores", "shell-quote", "shellquote", "shell_quote", "tag", "ctag", "color", "colour", "color-failed", "colour-failed", "colorfailed", "colourfailed", "color-fail", "colour-fail", "colorfail", "colourfail", "cf", "onall", "nonall", "filter-hosts", "filterhosts", "filter-host", "controlmaster", "transfer", "cleanup", "ctrl-c", "ctrlc", "no-ctrl-c", "no-ctrlc", "noctrlc", "compress", "open-tty", "tty", "T", "dry-run", "dryrun", "dr", "progress", "eta", "bar", "shuf", "recordenv", "record-env", "session", "plain", "tollef", "gnu", "link", "xapply", "will-cite", "willcite", "nn", "nonotice", "no-notice", "no-run-if-empty", "norunifempty", "csv", "help", "interactive", "verbose", "version", "show-limits", "showlimits", "exit", "semaphore", "fg", "bg", "wait", "shebang", "hashbang", "_pipe-means-argfiles", "Y", "skip-first-line", "skipfirstline", "_bug", "_unsafe", "pipe", "spreadstdin", "round-robin", "roundrobin", "round", "regexp", "regex", "remove-rec-sep", "removerecsep", "rrs", "output-as-files", "outputasfiles", "files", "output-as-files0", "outputasfiles0", "files0", "cat", "fifo", "pipe-part", "pipepart", "tee", "hgrp", "hostgrp", "hostgroup", "hostgroups", "embed")
  }
};
var PARALLEL_ARG_COUNTS = new Set(["max-args", "maxargs", "max-replace-args", "maxreplaceargs"]);
var PARALLEL_SEVERAL = new Set(["m", "X", "xargs", "L", "max-lines", "maxlines", "max-chars", "maxchars"]);
var UNREAD_RUNNERS = new Set(["parallel", "sem"]);
function runsGitConfigUnseen(cmd) {
  if (UNREAD_RUNNERS.has(cmd.name)) {
    const at = cmd.args.findIndex((a) => commandName(a) === "git" || /(?:^|[\s;&|(`])git\s/.test(a));
    if (at < 0)
      return false;
    const end = cmd.args.findIndex((a, i) => i > at && /^::::?\+?$/.test(a));
    const text = cmd.args.slice(at, end < 0 ? undefined : end).join(" ");
    let several = text.includes("{=");
    for (const [name, value] of parseOptions(cmd.args.slice(0, at), PARALLEL_OPTIONS).options) {
      if (PARALLEL_ARG_COUNTS.has(name))
        several ||= value !== "1";
      else if (PARALLEL_SEVERAL.has(name))
        several = true;
    }
    const placeholder = /\{[^{}\s]*\}/g;
    let steps;
    try {
      steps = extractCommands(placeholder.test(text) ? text.replace(placeholder, FILLED) : `${text} ${FILLED}`);
    } catch {
      return true;
    }
    return steps.some((step) => gitConfigFillRisky(step, several));
  }
  if (cmd.name !== "git" || cmd.args[gitSubcommandIndex(cmd.args)] !== "config" || !cmd.args.some((a) => a.includes("$")))
    return false;
  const names = [...inputVariables(cmd.script?.command ?? cmd.raw)].filter((n) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(n));
  if (!names.length)
    return false;
  const read = new RegExp(`\\$(?:\\{(?:${names.join("|")})(?![A-Za-z0-9_])[^}]*\\}|(?:${names.join("|")})(?![A-Za-z0-9_]))`, "g");
  const args = cmd.args.map((a) => a.replace(read, FILLED));
  const words = argumentWords(cmd);
  const several = args.some((a, i) => a !== cmd.args[i] && !(words.length === args.length && staysOneWord(words[i].word)));
  return args.some((a, i) => a !== cmd.args[i]) && gitConfigFillRisky({ ...cmd, args }, several);
}
function gitConfigFillRisky(step, several) {
  if (step.name !== "git" || step.args[gitSubcommandIndex(step.args)] !== "config")
    return false;
  return gitSetsRiskyConfig(step) || runtimeReach(step, several) !== null;
}
var READ_OPTIONS = {
  short: Object.fromEntries([..."adeiNnprstu"].map((c) => [c, c])),
  long: { ...valued("a", "d", "i", "n", "N", "p", "t", "u"), ...flags("e", "r", "s") }
};
var MAPFILE_OPTIONS = {
  short: Object.fromEntries([..."dnOstuCc"].map((c) => [c, c])),
  long: { ...valued("d", "n", "O", "s", "u", "C", "c"), ...flags("t") }
};
function inputVariables(line) {
  const names = new Set;
  let steps;
  try {
    steps = extractCommands(line);
  } catch {
    return names;
  }
  for (const step of steps) {
    const table = step.name === "read" ? READ_OPTIONS : step.name === "mapfile" || step.name === "readarray" ? MAPFILE_OPTIONS : null;
    if (table === null)
      continue;
    const { options, operands } = parseOptions(step.args, table);
    for (const [option, value] of options)
      if (option === "a" && value)
        names.add(value);
    if (step.name === "read")
      for (const name of operands.length ? operands : ["REPLY"])
        names.add(name);
    else
      names.add(operands.at(-1) ?? "MAPFILE");
  }
  return names;
}
function gitCloneConfig(rest) {
  return parseOptions(rest, GIT_CLONE_OPTIONS).options.flatMap(([name, value]) => name === "config" && value !== undefined ? [value] : []);
}
var GIT_CONFIG_OPTIONS = {
  short: { f: "file", t: "type", z: "null", l: "list", e: "edit" },
  long: {
    ...valued("file", "blob", "type", "value", "url", "default", "comment"),
    ...flags("global", "system", "local", "worktree", "bool", "int", "bool-or-int", "bool-or-str", "path", "expiry-date", "null", "name-only", "show-origin", "show-scope", "show-names", "includes", "all", "regexp", "fixed-value", "append", "get", "get-all", "get-regexp", "get-urlmatch", "replace-all", "add", "unset", "unset-all", "rename-section", "remove-section", "list", "edit", "get-color", "get-colorbool")
  }
};
var GIT_CLONE_OPTIONS = {
  short: { v: "verbose", q: "quiet", n: "no-checkout", l: "local", s: "shared", j: "jobs", o: "origin", b: "branch", u: "upload-pack", c: "config", 4: "ipv4", 6: "ipv6" },
  long: {
    ...valued("jobs", "template", "reference", "reference-if-able", "origin", "branch", "revision", "upload-pack", "depth", "shallow-since", "shallow-exclude", "separate-git-dir", "ref-format", "config", "server-option", "bundle-uri", "filter"),
    ...flags("verbose", "quiet", "progress", "reject-shallow", "no-checkout", "bare", "naked", "mirror", "local", "no-hardlinks", "shared", "recurse-submodules", "recursive", "dissociate", "single-branch", "tags", "shallow-submodules", "also-filter-submodules", "remote-submodules", "sparse", "ipv4", "ipv6")
  }
};
var GIT_REMOTE_ADD_OPTIONS = {
  short: { f: "fetch", t: "track", m: "master" },
  long: { ...valued("track", "master"), ...flags("fetch", "tags", "mirror") }
};
var GIT_CONFIG_SUBCOMMANDS = { list: false, edit: false, get: true, set: true, unset: true, "rename-section": true, "remove-section": true };
function parseGitConfig(args) {
  const subcommand = Object.prototype.hasOwnProperty.call(GIT_CONFIG_SUBCOMMANDS, args[0]) ? args[0] : undefined;
  const parsed = parseOptions(subcommand ? args.slice(1) : args, GIT_CONFIG_OPTIONS, subcommand ? GIT_CONFIG_SUBCOMMANDS[subcommand] : true);
  return { subcommand, ...parsed };
}
function gitRelocatedDir(args) {
  for (let i = 0;i < args.length - 1; i++) {
    if (args[i] === "-C" || args[i] === "--work-tree")
      return args[i + 1];
  }
  return null;
}
function gitRemoteArg(args) {
  for (let j = gitSubcommandIndex(args) + 1;j < args.length; j++) {
    if (args[j].startsWith("-"))
      continue;
    return args[j];
  }
  return null;
}
function labGitTarget(cmd, cwd, line) {
  if (gitAlias(cmd) !== null || gitMovesExecPath(cmd))
    return null;
  const sub = cmd.args[gitSubcommandIndex(cmd.args)];
  if (sub === "config" || sub === "remote" || sub === "clone") {
    const into = gitConfigDestinations(cmd, cwd, line);
    if (!into?.files.every(isLabWorktreePath))
      return null;
    const written = lineWrites(line, 0, cmd);
    if (written === null || written.some((t) => [into.dir, ...into.files].some((p) => movesConfigWrite(t, p))))
      return null;
    if (sub === "config")
      return into.files[0];
  }
  if (sub === "clean") {
    const own = (cmd.env ?? []).some((e) => e.startsWith("GIT_WORK_TREE="));
    if (!own && /\bGIT_(?:WORK_TREE|DIR)\b/.test(cmd.script?.command ?? cmd.raw))
      return null;
    const tree = gitEffectiveDir(cmd.args, cmd.env);
    const dir = tree === undefined ? cwd : pathResolve2(cwd, tree);
    return isLabWorktreePath(dir) ? dir : null;
  }
  const urls = cmd.args.filter((a) => REPO_URL_RE.test(a));
  if (urls.length > 0) {
    return urls.every(isLabRepoRef) ? labRepoRefName(urls[0]) : null;
  }
  const remote = gitRemoteArg(cmd.args);
  if (remote && ORG_REPO_RE.test(remote)) {
    return isLabRepoRef(remote) ? labRepoRefName(remote) : null;
  }
  const effectiveCwd = gitRelocatedDir(cmd.args) ?? cwd;
  return isLabWorktreePath(effectiveCwd) ? effectiveCwd : null;
}
var LAB_SQL_CLIS = new Set(["psql", "pg_dump", "pg_restore", "pg_dumpall", "mysql", "mysqldump"]);
var LAB_DB_NAME_RE = /^lab[-_]/i;
var CONNECTION_URI_RE = /\b(?:postgres(?:ql)?|mysql|mysqlx|mariadb):\/\/(?:([^:@/\s]*)(?::[^@/\s]*)?@)?([^/?#:\s]*)(?::\d+)?(?:\/([^?#\s]*))?/i;
var SQL_HOST_FLAGS = new Set(["-h", "--host"]);
var SQL_USER_FLAGS = new Set(["-U", "--username"]);
var SQL_DB_FLAGS = new Set(["-d", "--dbname"]);
function psqlLeavesDatabase(text, depth = 0, meta = true) {
  for (const s of psqlStatementTexts(text)) {
    const found = destructiveStatements(s, 0, true, false, true).find((st) => PG_CLUSTER_ROLE_LABELS.has(st.pattern) || PG_UNREADABLE_LABELS.has(st.pattern));
    if (found)
      return found.pattern;
  }
  const skeleton = metaSkeleton(withoutCopyData(text));
  if (meta && depth === 0 && skeleton.includes("\\"))
    return "a psql meta-command";
  const shared = /\b(?:(?:CREATE|ALTER|DROP)\s+(?:DATABASE|TABLESPACE)|(?:COMMENT|SECURITY\s+LABEL(?:\s+FOR\s+\S+)?)\s+ON\s+(?:DATABASE|TABLESPACE|ROLE))\b/i.exec(skeleton);
  if (shared) {
    const end = skeleton.indexOf(";", shared.index);
    const shown = sqlSkeleton(withoutCopyData(text), false, true, true).skeleton;
    return shown.slice(shared.index, end < 0 ? undefined : end).replace(/\s+/g, " ").trim().slice(0, STATEMENT_PREVIEW_CHARS);
  }
  if (depth >= SQL_RECURSION_LIMIT)
    return null;
  for (const m of text.matchAll(/\$([A-Za-z_]\w*)?\$([\s\S]*?)\$\1\$/g)) {
    const inner = psqlLeavesDatabase(m[2], depth + 1, meta);
    if (inner)
      return inner;
  }
  return null;
}
function changesClusterRoles(cmd, meta = true) {
  if (cmd.name === "pg_restore") {
    const opts = pgRestoreOptions(cmd.args);
    return opts === null || opts.some(([o]) => o === "--create" || o === "-C");
  }
  return cmd.name === "psql" && psqlLeavingStatement(cmd, meta) !== null;
}
function psqlLeavingStatement(cmd, meta = true) {
  const texts = sqlInputFor(cmd).texts;
  return [...texts, ...psqlVariableValues(cmd, texts)].map((t) => psqlLeavesDatabase(t, 0, meta)).find((l) => l !== null) ?? null;
}
function labSqlTarget(cmd) {
  const { args } = cmd;
  if (cmd.name === "mysql") {
    const db = mysqlDatabase(args);
    if (db === undefined || !args.includes(`--database=${db}`) || args.some((a) => a === "-D" || /^-[^-]*D/.test(a) || a === "--database"))
      return null;
    return LAB_DB_NAME_RE.test(db) && !mysqlLeavesDatabase(cmd, db) ? db : null;
  }
  if (cmd.name === "psql" || cmd.name === "pg_restore") {
    if (cmd.name === "psql" && !args.some((a) => a === "--no-psqlrc" || /^-[A-Za-z]*X/.test(a)))
      return null;
    const { database, hidden, named, conninfo } = libpqTarget(args, cmd.env ?? []);
    if (hidden !== undefined || !(named === "option" || named === "operand" && conninfo && cmd.name === "psql"))
      return null;
    return database !== undefined && LAB_DB_NAME_RE.test(database) ? database : null;
  }
  let db;
  const fromConnection = (value) => {
    const uri = CONNECTION_URI_RE.exec(value);
    if (uri)
      return uri[3] || undefined;
    return /\b(?:dbname|database)=([^\s'"]+)/i.exec(value)?.[1];
  };
  for (let i = 0;i < args.length; i++) {
    const a = args[i];
    const eq = a.match(/^(?:--dbname|--database)=(.+)$/);
    if (eq) {
      db = fromConnection(eq[1]) ?? eq[1];
      continue;
    }
    if (SQL_DB_FLAGS.has(a) || a === "-D" || a === "--database") {
      const v = args[i + 1];
      if (v !== undefined && !v.startsWith("-"))
        db = fromConnection(v) ?? v;
      i++;
      continue;
    }
    if (SQL_HOST_FLAGS.has(a) || SQL_USER_FLAGS.has(a)) {
      i++;
      continue;
    }
    db = fromConnection(a) ?? db;
  }
  return db !== undefined && LAB_DB_NAME_RE.test(db) ? db : null;
}
var MYSQL_SHORT_VALUES = "DehPSu";
var MYSQL_LONG_VALUES = new Set([
  "--database",
  "--execute",
  "--host",
  "--port",
  "--socket",
  "--user",
  "--default-character-set",
  "--login-path",
  "--defaults-file",
  "--defaults-extra-file",
  "--init-command",
  "--pager",
  "--prompt",
  "--tee",
  "--protocol",
  "--bind-address"
]);
function mysqlDatabase(args) {
  let option;
  for (let i = 0;i < args.length; i++) {
    const a = args[i];
    if (a === "--")
      return args[i + 1] ?? option;
    if (a.startsWith("--")) {
      const eq = a.indexOf("=");
      const name = eq < 0 ? a : a.slice(0, eq);
      const value = eq < 0 ? MYSQL_LONG_VALUES.has(name) ? args[++i] : undefined : a.slice(eq + 1);
      if (eq < 0 && !MYSQL_LONG_VALUES.has(name) && !/^--(?:no-|skip-|disable-|enable-)?[a-z-]+$/.test(name))
        return;
      if (name === "--database")
        option = value;
      continue;
    }
    if (a.length > 1 && a.startsWith("-")) {
      for (let j = 1;j < a.length; j++) {
        if (!MYSQL_SHORT_VALUES.includes(a[j])) {
          if (a[j] === "p")
            break;
          continue;
        }
        const value = j + 1 < a.length ? a.slice(j + 1) : args[++i];
        if (a[j] === "D")
          option = value;
        break;
      }
      continue;
    }
    return a;
  }
  return option;
}
function mysqlLeavesDatabase(cmd, db) {
  const input = sqlInputFor(cmd);
  if (input.unreadable)
    return true;
  const notSql = new Set(cmd.args.filter((a, i) => !/^(?:-e|--execute)$/.test(cmd.args[i - 1] ?? "") && !/^(?:-e.|--execute=)/.test(a)));
  return input.texts.filter((t) => !notSql.has(t)).some((text) => {
    const skeleton = stripSqlLiteralsAndComments(text);
    const qualifiers = [...skeleton.matchAll(/(\S*?)\s*\.\s*[A-Za-z_$`]/g)].map((m) => /([\w$]+)$/.exec(m[1])?.[1]);
    if (qualifiers.some((q) => q !== db))
      return true;
    return /\b(?:CREATE|ALTER|DROP)\s+TABLESPACE\b/i.test(skeleton) || skeleton.includes("\\") || /(?:^|;)\s*(?:USE|CONNECT|SOURCE)\b/i.test(skeleton) || /\b(?:CREATE|ALTER|DROP|RENAME)\s+(?:DATABASE|SCHEMA)\b/i.test(skeleton);
  });
}
var LAB_RESOURCE_RE = /^lab-/;
function renderProvenTarget(cmd, accepts) {
  const shape = renderShape(cmd.args);
  if (shape?.entry.kind !== "proof" || shape.output === "interactive" || shape.help)
    return null;
  if (shape.operands.length !== 1 || !accepts(shape.operands[0]))
    return null;
  return renderResourceIds(cmd.args).every(accepts) ? shape.operands[0] : null;
}
function labRenderTarget(cmd) {
  return renderProvenTarget(cmd, (r) => LAB_RESOURCE_RE.test(r) && !RENDER_RESOURCE_ID_RE.test(r));
}
function labGhTarget(cmd) {
  const target = cmd.args[2];
  if (!target)
    return null;
  const { ghDeletable } = currentLabScope();
  return ghDeletable?.test(target) ? target : null;
}
function labTargetOf(cmd, cwd = currentWorkingDir(), line = cmd.script?.command ?? cmd.raw) {
  switch (cmd.name) {
    case "git":
      return labGitTarget(cmd, cwd, line);
    case "render":
      return labRenderTarget(cmd);
    case "gh":
      return cmd.args[0] === "repo" && cmd.args[1] === "delete" ? labGhTarget(cmd) : null;
    default:
      return LAB_SQL_CLIS.has(cmd.name) && !changesClusterRoles(cmd) ? labSqlTarget(cmd) : null;
  }
}
function logLabScope(message) {
  console.error(`lab-scope: ${message}`);
}
var DEV_SCOPE_FILE_ENV = "BOOTSTRAP_DEV_SCOPE_FILE";
var DEV_SCOPE_FILE = "dev-scope.local.json";
var SNOWFLAKE_NAME_RE = /^[A-Za-z0-9_.-]{1,128}$/;
var STANDING_GRANT_CLASSES = new Set([
  "account-admin",
  "CREATE DATABASE",
  "CREATE WAREHOUSE",
  "ALTER WAREHOUSE",
  "CREATE SHARE",
  "ALTER SHARE ADD ACCOUNTS",
  "CREATE MANAGED ACCOUNT",
  "GRANT USAGE TO SHARE",
  "GRANT SELECT TO SHARE",
  "GRANT REFERENCE_USAGE TO SHARE"
]);
function standingGrantClasses(skeleton) {
  const s = skeleton.trim().replace(/\s+/g, " ");
  if (DATA_BEARING_ADMIN.test(s))
    return null;
  if (/^CREATE (?:TRANSIENT )?DATABASE (?!ROLE\b)/i.test(s))
    return ["CREATE DATABASE"];
  if (/^CREATE WAREHOUSE\b/i.test(s))
    return ["CREATE WAREHOUSE"];
  if (/^ALTER WAREHOUSE\b/i.test(s))
    return ["ALTER WAREHOUSE"];
  if (/^CREATE SHARE\b/i.test(s))
    return ["CREATE SHARE"];
  if (/^ALTER SHARE (?:IF EXISTS )?\S+ ADD ACCOUNTS?\b/i.test(s))
    return ["ALTER SHARE ADD ACCOUNTS"];
  if (/^CREATE MANAGED ACCOUNT\b/i.test(s))
    return ["CREATE MANAGED ACCOUNT"];
  const grant = /^GRANT ([A-Z_][A-Z_ ,]*?) ON .+ TO SHARE \S+$/i.exec(s);
  if (grant)
    return grant[1].split(",").map((p) => `GRANT ${p.trim().toUpperCase()} TO SHARE`);
  return null;
}
var DATA_BEARING_ADMIN = /\b(?:CLONE|REFRESH|REPLICA\s+OF|(?:ENABLE|DISABLE)\s+(?:REPLICATION|FAILOVER)|PRIMARY|FROM\s+BACKUP\s+SET)\b|^\s*ALTER\s+TASK\b[\s\S]*\bRESUME\b/i;
function taskBody(text, skeleton) {
  const at = skeleton.search(/\bAS\b/i);
  return at < 0 ? null : { text: text.slice(at + 2), skeleton: skeleton.slice(at + 2) };
}
function bodyTarget(text) {
  const found = writeTarget(text);
  if (found)
    return found;
  const m = /^\s*(?:DELETE\s+FROM|TRUNCATE\s+(?:TABLE\s+)?(?:IF\s+EXISTS\s+)?|MERGE\s+INTO)\s+((?:"(?:[^"]|"")+"|[A-Za-z0-9_$]+)(?:\.(?:"(?:[^"]|"")+"|[A-Za-z0-9_$]+))*)(?![\w$."]|\s*,)/i.exec(oneLine(text));
  const parts = m?.[1].match(/"(?:[^"]|"")+"|[^.]+/g)?.map(snowflakeIdentifier) ?? [];
  return m && parts.every((p) => p !== null) ? { kind: "table", parts } : null;
}
function accountAdminStatement(skeleton) {
  const s = skeleton.trim().replace(/\s+/g, " ");
  if (DATA_BEARING_ADMIN.test(s))
    return false;
  return /^(?:CREATE|ALTER) (?:TRANSIENT )?(?:DATABASE|SCHEMA|WAREHOUSE|ROLE|TASK|SHARE|NOTIFICATION INTEGRATION|DATABASE ROLE)\b/i.test(s) || /^CREATE MANAGED ACCOUNT\b/i.test(s) || /^GRANT .+ TO (?:DATABASE )?(?:ROLE|SHARE) \S+(?: WITH GRANT OPTION)?$/i.test(s) || /^REVOKE .+ FROM (?:DATABASE )?(?:ROLE|SHARE) \S+(?: (?:CASCADE|RESTRICT))?$/i.test(s);
}
function parseDevScope(text) {
  let raw;
  try {
    raw = JSON.parse(text);
  } catch {
    return null;
  }
  const entries = raw?.snowflake;
  if (!Array.isArray(entries))
    return null;
  if (new Set(entries.map((e) => e?.connection)).size !== entries.length)
    return null;
  for (const e of entries) {
    if (!e || typeof e !== "object" || typeof e.connection !== "string" || !SNOWFLAKE_NAME_RE.test(e.connection))
      return null;
    if (!Array.isArray(e.databases) || e.databases.length === 0 || !e.databases.every((d) => typeof d === "string" && /^[A-Za-z_][A-Za-z0-9_$]{0,254}$/.test(d))) {
      return null;
    }
    if (e.dbtAccounts !== undefined && (!Array.isArray(e.dbtAccounts) || !e.dbtAccounts.every((a) => typeof a === "string" && /^[A-Za-z0-9._-]{1,255}$/.test(a)))) {
      return null;
    }
    if (e.login !== undefined) {
      const l = e.login;
      if (!l || typeof l !== "object" || typeof l.user !== "string" || !SNOWFLAKE_NAME_RE.test(l.user) || typeof l.account !== "string" || !SNOWFLAKE_NAME_RE.test(l.account) || l.verifiedUntil !== undefined && typeof l.verifiedUntil !== "string") {
        return null;
      }
    }
  }
  const scope = { snowflake: entries };
  const grants = raw.standingGrants;
  if (grants !== undefined) {
    if (!grants || typeof grants !== "object" || Array.isArray(grants))
      return null;
    for (const [connection, classes] of Object.entries(grants)) {
      if (!SNOWFLAKE_NAME_RE.test(connection) || !Array.isArray(classes) || !classes.every((c) => typeof c === "string" && STANDING_GRANT_CLASSES.has(c))) {
        return null;
      }
    }
    scope.standingGrants = grants;
  }
  const own = raw.ownRoles;
  if (own !== undefined) {
    if (!own || typeof own !== "object" || Array.isArray(own))
      return null;
    for (const [connection, roles] of Object.entries(own)) {
      if (!SNOWFLAKE_NAME_RE.test(connection) || !Array.isArray(roles) || !roles.every((r) => typeof r === "string" && /^[A-Za-z_][A-Za-z0-9_$]{0,254}$/.test(r))) {
        return null;
      }
    }
    scope.ownRoles = own;
  }
  const render = raw.render;
  if (render === undefined)
    return scope;
  const resources = render?.resources;
  if (!Array.isArray(resources) || resources.length === 0 || !resources.every((r) => typeof r === "string" && RENDER_RESOURCE_ID_RE.test(r))) {
    return null;
  }
  return { ...scope, render: { resources } };
}
function renderWords(cmd) {
  const script = cmd.script;
  if (!script || cmd.pos === undefined)
    return null;
  let node;
  try {
    node = walkCommandNodes(parseShell(script.command)).find((n) => n.pos === cmd.pos);
  } catch {
    return null;
  }
  const words = node?.suffix ?? [];
  return words.length === cmd.args.length && words.every((w, i) => wordValue(w) === cmd.args[i]) ? words : null;
}
function renderLiteralArgs(cmd) {
  const words = renderWords(cmd);
  if (!words)
    return cmd.args;
  return cmd.args.map((arg, i) => {
    const parts = words[i].parts ?? [];
    const literal = parts.length > 0 && parts.every((part) => part?.type === "SingleQuoted" || part?.type === "DoubleQuoted" && (part.parts ?? []).every((inner) => inner?.type === "Literal"));
    return literal ? arg.replace(new RegExp(RENDER_EXPANDS.source, "g"), "_") : arg;
  });
}
function renderDevRead(args, listed) {
  const [command, second, third, ...rest] = args;
  if (args.length === 3 && RENDER_KNOWN.has(command) && listed.has(second) && /^(?:-h|--help)$/.test(third))
    return second;
  const output = (flag, value) => /^(?:-o|--output)$/.test(flag) && RENDER_PLAIN_OUTPUT.has(value ?? "");
  if ((command === "deploys" || command === "jobs") && second === "list" && listed.has(third)) {
    for (let i = 0;i < rest.length; i += 2) {
      if (!output(rest[i], rest[i + 1]) && !(rest[i] === "--limit" && /^\d+$/.test(rest[i + 1] ?? "")))
        return null;
    }
    return third;
  }
  if (command !== "psql" || !listed.has(second))
    return null;
  const flags = args.slice(2);
  let sql = 0;
  for (let i = 0;i < flags.length; i += 2) {
    const value = flags[i + 1];
    if (/^(?:-c|--command)$/.test(flags[i]) && value !== undefined && !value.includes("\\"))
      sql++;
    else if (!output(flags[i], value))
      return null;
  }
  return sql === 1 ? second : null;
}
function runsAlone(cmd) {
  const line = cmd.script?.command;
  return line !== undefined && !changesShellState(line) && extractCommands(line).length === 1;
}
var PG_DIRECT_CLIENTS = new Set(["psql", "dropdb", "createdb", "pg_dump", "pg_dumpall", "pg_restore"]);
function programCanDiffer(cmd) {
  const line = cmd.script?.command;
  const authOnly = (assignments) => PG_DIRECT_CLIENTS.has(cmd.name) ? assignments.every((a) => /^PGPASSWORD=/.test(a)) : !assignments.length;
  if (line === undefined)
    return true;
  const looped = /\b(?:for|while|until)\b/.test(line);
  const after = cmd.pos === undefined || looped ? Infinity : cmd.pos + cmd.raw.length;
  const before = (c) => looped || cmd.pos === undefined || c.pos === undefined || c.pos < cmd.pos;
  return !authOnly(cmd.env ?? []) || new RegExp(`(?:^|\\s)\\S*/${cmd.name}\\s`).test(cmd.raw) || changesShellState(line, (name) => name === "PGPASSWORD" && PG_DIRECT_CLIENTS.has(cmd.name), after) || extractCommands(line).some((c) => before(c) && ENVIRONMENT_CHANGERS.has(c.name) && !(c.name === "export" && c.args.length > 0 && authOnly(c.args))) || cmd.args.some((a) => a.search(COPY_PROGRAM) >= 0);
}
function renderDevTarget(cmd) {
  if (!RENDER_UNDER_SAFE_WRAPPERS_RE.test(cmd.raw) || cmd.env?.length)
    return null;
  if (RENDER_DATASTORE_DELETE.test(renderShape(cmd.args)?.command ?? ""))
    return null;
  const listed = new Set(currentDevScope()?.render?.resources ?? []);
  if (renderPsqlPrivilegeChange(cmd.args))
    return null;
  const args = renderLiteralArgs(cmd);
  const accepts = (r) => listed.has(r);
  const unread = args.some((a) => RENDER_EXPANDS.test(a)) || programCanDiffer(cmd) || cmd.args[0] === "psql" && !runsAlone(cmd);
  const read = unread ? null : renderDevRead(args, listed);
  const target = read && renderResourceIds(args).every(accepts) ? read : renderProvenTarget({ ...cmd, args }, accepts);
  return target ? `render resource ${target}` : null;
}
function renderPsqlPrivilegeChange(args) {
  if (args[0] !== "psql")
    return null;
  for (const word of args.slice(2)) {
    const sql = word.replace(/^(?:--command=|-c)/, "");
    const leaves = psqlLeavesDatabase(sql);
    if (leaves)
      return leaves;
  }
  return null;
}
function renderExpansionsAreSql(cmd) {
  if (!cmd.args.some((a) => RENDER_EXPANDS.test(a)))
    return true;
  const words = renderWords(cmd);
  const quoted = (part) => part?.type === "SingleQuoted" || part?.type === "DoubleQuoted";
  return !!words && cmd.args.every((a, i) => !RENDER_EXPANDS.test(a) || cmd.args[0] === "psql" && /^(?:-c|--command)$/.test(cmd.args[i - 1] ?? "") && !a.startsWith("$") && !a.includes("@") && !!words[i].parts?.length && words[i].parts.every(quoted));
}
function onlyCopiesFromFiles(word) {
  const metas = [...word.matchAll(/\\([A-Za-z!?]+)/g)];
  return metas.length > 0 && metas.every((m) => m[1].toLowerCase() === "copy") && word.split(`
`).filter((l) => l.includes("\\")).every((l) => /^\s*\\copy\s+[^\\]*?\bfrom\s+(?!program\b|p?stdin\b)(?:'[^'\\]*'|"[^"\\]*"|[^\s;'"\\]+)[^\\]*$/i.test(l));
}
function renderDevHeld(cmd, psqlrcAllowed = false) {
  const raw = (cmd.env ?? []).every((e) => /^PGPASSWORD=/.test(e)) ? cmd.raw.replace(/^(?:PGPASSWORD=(?:'[^']*'|"(?:[^"\\]|\\.)*"|[^\s'"]+)\s+)+/, "") : cmd.raw;
  if (!raw.startsWith(`${cmd.name} `) || programCanDiffer(cmd) || !renderEnvironmentProven(cmd, cmd.script?.command))
    return null;
  const listed = new Set(currentDevScope()?.render?.resources ?? []);
  const ids = [...new Set(renderResourceIds(cmd.args))];
  if (!ids.length || !ids.every((id) => listed.has(id)))
    return null;
  if (cmd.args.some((a) => a === "--" || a.includes("\\") && !(cmd.name === "psql" && onlyCopiesFromFiles(a))))
    return null;
  if (cmd.name === "render") {
    if (!renderExpansionsAreSql(cmd))
      return null;
    const shape = renderShape(cmd.args);
    return (shape ? shape.entry.kind === "proof" && shape.operands.length === 1 : !RENDER_EXPANDS.test(cmd.args[0]) && listed.has(cmd.args[1])) ? ids : null;
  }
  return pgStaysOnListedHost(cmd, ids, psqlrcAllowed) ? ids : null;
}
var isListedPgHost = (host, ids) => ids.some((id) => !!host?.startsWith(`${id}.`) && /^[a-z0-9-]+-postgres\.render\.com$/.test(host.slice(id.length + 1)));
function readsOnlyPlainFiles(cmd) {
  if (!cmd.args.some((a) => /^-[A-Za-z]*f/.test(a) || a.startsWith("--file")))
    return false;
  const input = sqlInputFor(cmd);
  return !input.unreadable && input.texts.every((t) => !t.includes("\\") || onlyCopiesFromFiles(t));
}
function pgStaysOnListedHost(cmd, ids, psqlrcAllowed) {
  if (cmd.chdir !== undefined || LIBPQ_REDIRECT_ENV.some((k) => LIVE_LOCAL_PG_HOST.env[k] !== undefined))
    return false;
  const literalWord = (w, i) => isLiteralShellWord(w) || cmd.name === "psql" && /^"[^"$`]*"$/.test(w) && onlyCopiesFromFiles(cmd.args[i]);
  if (!writtenArgs(cmd)?.every(literalWord))
    return false;
  const target = cmd.name === "psql" ? psqlTarget(cmd.args, readsOnlyPlainFiles(cmd)) : cmd.name === "dropdb" ? dropdbTarget(cmd.args) : cmd.name === "pg_restore" ? pgRestoreTarget(cmd.args) : null;
  return !!target && (psqlrcAllowed || target.noPsqlrc) && isListedPgHost(target.host, ids);
}
var renderDeletesDatastore = (cmd) => cmd.name === "dropdb" || RENDER_DATASTORE_DELETE.test(renderShape(cmd.args)?.command ?? "");
function renderDevHoldReason(cmd, reason) {
  const psqlLeaves = cmd.name === "psql" && reason.includes(SQL_WRITE) ? psqlLeavingStatement(cmd, false) : null;
  const ids = reason.includes(RENDER_CHANGE_REASON) || psqlLeaves ? renderDevHeld(cmd) : null;
  if (!ids)
    return reason;
  const privilege = cmd.name === "render" ? renderPsqlPrivilegeChange(cmd.args) : psqlLeaves;
  const why = renderDeletesDatastore(cmd) ? "Render keeps no backup of a deleted datastore" : privilege && PG_CLUSTER_ROLE_LABELS.has(privilege) ? `it changes roles or objects the whole cluster holds (${privilege}), not only this database` : privilege === "\\connect" ? "its SQL connects to another database (\\connect), which the listing does not cover" : privilege && !PG_UNREADABLE_LABELS.has(privilege) ? `its SQL acts outside this database (${privilege}), which the listing does not cover` : privilege ? `it runs SQL the guard can't read (${privilege}), which could change roles or privileges` : "the guard can't confirm what this form does there";
  return `${RENDER_DEV_HOLD} ${ids.join(", ")}: ${why}.`;
}
function renderDevPsqlFix(cmd) {
  if (cmd.name !== "psql" || !onlyListedRender(cmd) || cmd.args.some((a) => a === "--no-psqlrc" || /^-[A-Za-z]*X/.test(a)))
    return null;
  const ids = [...new Set(renderResourceIds(cmd.args))];
  return `Add -X: psql on dev database ${ids.join(", ")} is read as dev only with -X (--no-psqlrc), since a psqlrc file can connect somewhere other than the -h shown. Run the same command again with -X added.`;
}
function renderDevExpansionFix(cmd) {
  const script = cmd.script;
  if (!script || !cmd.args.some((a) => RENDER_EXPANDS.test(a)))
    return null;
  const words = renderWords(cmd);
  if (!words)
    return null;
  script.view ??= viewShell(script.command);
  const unread = [];
  const args = [];
  for (let i = 0;i < cmd.args.length; i++) {
    if (!RENDER_EXPANDS.test(cmd.args[i])) {
      args.push(cmd.args[i]);
      continue;
    }
    let written = "";
    for (const part of words[i].parts ?? []) {
      if (part?.type === "Literal" || part?.type === "SingleQuoted") {
        written += String(part.value ?? "");
        continue;
      }
      if (part?.type !== "DoubleQuoted")
        return null;
      for (const inner of part.parts ?? []) {
        if (inner?.type === "Literal") {
          written += String(inner.value ?? "");
          continue;
        }
        const text = String(inner?.text ?? "");
        if (text.includes("@"))
          return null;
        if (!evalWord(`"${text}"`, script.view, words[i].pos).unresolved.length)
          return null;
        if (!unread.includes(text))
          unread.push(text);
        written += "_";
      }
    }
    args.push(written);
  }
  const listed = new Set(currentDevScope()?.render?.resources ?? []);
  const target = renderProvenTarget({ ...cmd, args }, (r) => listed.has(r));
  if (target === null)
    return null;
  const named = unread.map((u) => `\`${clip(u, 80)}\``).join(", ");
  return `${target} is listed as dev, but ${named} can't be read before the command runs, so the guard can't see what it does. Write the value out (a secret belongs in the service's environment instead) and it runs without approval.`;
}
function currentDevScope() {
  const file = deploymentFilePath(DEV_SCOPE_FILE, DEV_SCOPE_FILE_ENV);
  if (!file)
    return null;
  try {
    return parseDevScope(readFileSync3(file, "utf-8"));
  } catch {
    return null;
  }
}
var SNOW_SQL_VALUE_FLAGS = new Set(["-c", "--connection", "-q", "--query", "--format", "--warehouse", "--enable-templating"]);
var SNOW_SQL_BARE_FLAGS = new Set(["--silent", "--verbose", "--debug", "--enhanced-exit-codes"]);
var SAFE_WRAPPERS_PREFIX = String.raw`^(?:(?:g?timeout\s+\d+(?:\.\d+)?[smhd]?|nohup|time)\s+)*`;
var SNOW_UNDER_SAFE_WRAPPERS_RE = new RegExp(`${SAFE_WRAPPERS_PREFIX}snow\\s`);
var RENDER_UNDER_SAFE_WRAPPERS_RE = new RegExp(`${SAFE_WRAPPERS_PREFIX}render\\s`);
var ENVIRONMENT_CHANGERS = new Set(["export", "set", "source", ".", "declare", "typeset", "env", "eval", "readonly", "local", "alias", "unset", "read", "mapfile", "readarray", "getopts", "let", "trap"]);
var SET_ERROR_OPTIONS = new Set(["errexit", "nounset", "pipefail"]);
function setsOnlyErrorOptions(args) {
  if (!args.length)
    return false;
  for (let i = 0;i < args.length; i++) {
    const m = args[i].match(/^[-+]([eu]*)(o?)$/);
    if (!m || !m[1] && !m[2])
      return false;
    if (m[2] && !SET_ERROR_OPTIONS.has(args[++i] ?? ""))
      return false;
  }
  return true;
}
function setsVariableByOption(cmd) {
  return cmd.name === "printf" && cmd.args.some((a) => /^-v/.test(a)) || cmd.name === "wait" && cmd.args.some((a) => /^-[a-z]*p/.test(a));
}
function changesShellState(command, harmless = () => false, from = Infinity) {
  const found = (node) => {
    if (!node || typeof node !== "object")
      return false;
    if (Array.isArray(node))
      return node.some(found);
    const pos = node.pos;
    if (typeof pos === "number" && pos >= from)
      return false;
    const type = node.type;
    const name = node.name;
    if (type === "Assignment" && typeof name === "string" && harmless(name))
      return false;
    if (type === "Assignment" || type === "For" || type === "Select" || type === "Function" || type === "ArithmeticCommand" || type === "ArithmeticFor")
      return true;
    return Object.values(node).some(found);
  };
  if (/\$\{[^}]*?=|\$\(\(/.test(command))
    return true;
  try {
    return found(parseShell(command));
  } catch {
    return true;
  }
}
function snowflakeIdentifier(part) {
  const quoted = part.match(/^"((?:[^"]|"")+)"$/);
  if (quoted)
    return quoted[1].replace(/""/g, '"');
  return /^[A-Za-z_][A-Za-z0-9_$]*$/.test(part) ? part.toUpperCase() : null;
}
function unfilledSnowTemplate(text, cmd, read = (sql) => sql) {
  if (snowTemplating(cmd).some((t) => t === "JINJA" || t === "ALL"))
    return true;
  const { legacy, standard } = snowTemplateSyntaxes(cmd);
  if (!legacy && !standard)
    return false;
  if (/[&<{]\/\*/.test(text))
    return true;
  return [...snowTemplateReadings(text, cmd), text].some((reading) => {
    const sql = read(reading);
    const rest = legacy ? sql.replace(/&&/g, "") : sql;
    return sql.includes("{#") || legacy && (/&&\{/.test(sql) || /&\{|&[A-Za-z_]/.test(rest)) || standard && rest.includes("<%");
  });
}
function snowTemplateReadings(text, cmd) {
  const spliced = snowLexed(text, true);
  const exact = spliced.exact && !text.includes("://") && !/(?=!)(?<=(?:^|;)\s*)!/m.test(spliced.text) && !cmd.args.some((a) => a.startsWith("--retain-comments"));
  return exact ? [spliced.text] : [text, spliced.text];
}
var SNOW_SQL_NO_VALUE_FLAGS = new Set([...SNOW_SQL_BARE_FLAGS, "-i", "--stdin", "-v", "-x", "--temporary-connection", "--retain-comments", "--single-transaction", "--local-only", "--no-prompt-exit-repl"]);
function snowTemplateSyntaxes(cmd) {
  const values = snowTemplating(cmd);
  const placed = cmd.args.every((a, i) => {
    if (a !== "--enable-templating" && !a.startsWith("--enable-templating="))
      return true;
    const before = cmd.args[i - 1] ?? "";
    return !before.startsWith("-") || before.includes("=") || SNOW_SQL_NO_VALUE_FLAGS.has(before);
  });
  const known = placed && values.length > 0 && values.every((v) => ["LEGACY", "STANDARD", "JINJA", "ALL", "NONE"].includes(v));
  if (known && values.every((v) => v === "NONE"))
    return { legacy: false, standard: false };
  if (!known || values.includes("ALL") || values.includes("NONE"))
    return { legacy: true, standard: true };
  return { legacy: values.includes("LEGACY"), standard: values.includes("STANDARD") };
}
function snowTemplating(cmd) {
  const values = [];
  for (let i = 0;i < cmd.args.length; i++) {
    const v = optionValueAt(cmd.args, i, "--enable-templating");
    if (v !== undefined)
      values.push(...v.toUpperCase().split(","));
  }
  return values;
}
var SNOW_OBJECT_NAME = String.raw`((?:"(?:[^"]|"")+"|[A-Za-z0-9_$]+)(?:\.(?:"(?:[^"]|"")+"|[A-Za-z0-9_$]+))*)`;
function statementTarget(pattern, statement) {
  const s = oneLine(statement.slice(0, STATEMENT_MAX_CHARS));
  const name = SNOW_OBJECT_NAME;
  const m = pattern === "DROP" ? s.match(new RegExp(String.raw`^DROP\s+(MATERIALIZED\s+VIEW|\w+)\s+(?:IF\s+EXISTS\s+)?` + name + String.raw`\s*(?:CASCADE|RESTRICT)?\s*$`, "i")) : pattern === "TRUNCATE" ? s.match(new RegExp(String.raw`^TRUNCATE\s+(?:(TABLE)\s+)?(?:IF\s+EXISTS\s+)?` + name + String.raw`\s*$`, "i")) : pattern === "DELETE FROM" ? s.match(new RegExp(String.raw`^DELETE\s+FROM()\s+` + name + String.raw`(?:\s|$)`, "i")) : pattern === "CREATE OR REPLACE" ? s.match(new RegExp(String.raw`^CREATE\s+OR\s+REPLACE\s+((?:(?:TEMP|TEMPORARY|EXTERNAL|MATERIALIZED|TRANSIENT|SECURE)\s+)*\w+)\s+(?:IF\s+NOT\s+EXISTS\s+)?` + name + String.raw`(?:\s|\(|$)`, "i")) : pattern === "INSERT OVERWRITE" ? s.match(new RegExp(String.raw`^INSERT\s+OVERWRITE\s+(?:INTO\s+)?(?:(TABLE)\s+)?(?!INTO\s)` + name + String.raw`(?:\s|\(|$)`, "i")) : pattern === "MERGE" ? s.match(new RegExp(String.raw`^MERGE\s+INTO()\s+` + name + String.raw`(?:\s|$)`, "i")) : pattern === "ALTER ... DROP" ? s.match(new RegExp(String.raw`^ALTER\s+(\w+)\s+(?:IF\s+EXISTS\s+)?` + name + String.raw`\s`, "i")) : pattern === "UPDATE without WHERE" ? s.match(new RegExp(String.raw`^UPDATE()\s+` + name + String.raw`\s`, "i")) : null;
  if (!m)
    return null;
  const parts = snowObjectParts(m[2]);
  return parts && { kind: (m[1] || "table").toLowerCase().replace(/\s+/g, " "), parts };
}
var TRUSTED_LOGIN_VALUE_FLAGS = new Set(["-c", "--connection", "-q", "--query", "-f", "--filename", "-D", "--variable", "--env", "--enable-templating", "-o", "--option", "--database", "--dbname", "--schema", "--schemaname", "--role", "--rolename", "--warehouse", "--format"]);
var TRUSTED_LOGIN_BARE_FLAGS = new Set(["-i", "--stdin", "--silent", "-v", "--verbose", "--debug", "--enhanced-exit-codes", "--retain-comments", "--single-transaction"]);
var DEV_LOGIN_MAX_HORIZON_MS = 3 * 24 * 60 * 60 * 1000;
var TRUSTED_CONNECTION_KEYS = new Set(["account", "user", "role", "warehouse", "database", "schema", "authenticator", "private_key_path", "private_key_file"]);
function trustedConnectionEntry(key, value) {
  if (TRUSTED_CONNECTION_KEYS.has(key))
    return typeof value === "string";
  if (key !== "session_parameters" || !value || typeof value !== "object" || Array.isArray(value))
    return false;
  const params = Object.entries(value);
  return params.length === 1 && params[0][0].toUpperCase() === "QUERY_TAG" && typeof params[0][1] === "string";
}
function configLocked(file) {
  try {
    accessSync(file, fsConstants.W_OK);
    return false;
  } catch (err) {
    return err.code === "EROFS";
  }
}
var devLoginTestHooks = { configLocked };
function trustedDevLogin(section, file, login) {
  if (!login?.verifiedUntil || !section || typeof section !== "object" || Array.isArray(section))
    return false;
  const until = Date.parse(login.verifiedUntil);
  if (!Number.isFinite(until) || until <= Date.now() || until > Date.now() + DEV_LOGIN_MAX_HORIZON_MS)
    return false;
  try {
    if (lstatSync2(dirname4(file)).isSymbolicLink() || lstatSync2(file).isSymbolicLink() || !devLoginTestHooks.configLocked(file))
      return false;
  } catch {
    return false;
  }
  if (!Object.entries(section).every(([k, v]) => trustedConnectionEntry(k, v)))
    return false;
  const get = (k) => section[k];
  return get("user")?.toUpperCase() === login.user.toUpperCase() && get("account")?.toUpperCase() === login.account.toUpperCase() && get("authenticator")?.toUpperCase() === "SNOWFLAKE_JWT" && Boolean(get("private_key_path") ?? get("private_key_file"));
}
var SNOW_ENVIRONMENT_NAME = /^(?:HOME|PATH|EXECIGNORE|SNOWFLAKE_\w*|PYTHON\w*|LD_\w+)$/;
var SNOW_CONNECTOR_NAME = /^(?:TMPDIR|NETRC|VIRTUAL_ENV|EDITOR|_?SNOW\w*|SF_\w*|CORTEX_\w+|PRIVATE_KEY\w*|XDG_\w+|SSL\w*|REQUESTS_\w+|CURL_\w+|AWS_\w+|AZURE_\w+|IDENTITY_\w+|MANAGED_IDENTITY\w*|GOOGLE_\w+|PIP_\w+|CONDA_\w+|ARROW_\w+|[A-Za-z]+_[Pp][Rr][Oo][Xx][Yy])$/;
var RENDER_ENVIRONMENT_NAME = /^(?:HOME|PATH|EXECIGNORE|RENDER_\w*|CURL_HOME|XDG_\w+|SSL_\w+|SSH_\w+|PG(?!PASSWORD$)\w+|LD_\w+)$/;
var BASH_SPECIAL_NAME = /^(?:BASH\w*|RANDOM|SRANDOM|SECONDS|OPTIND|OPTARG|OPTERR|LINENO|HISTCMD|EPOCH\w+|FUNCNAME|FUNCNEST|GROUPS|DIRSTACK|COMP_\w+|IFS|OLDPWD|PWD|SHELLOPTS|PS4|PROMPT_COMMAND|ENV|CDPATH|GLOBIGNORE|HIST\w*|TMOUT|IGNOREEOF|POSIXLY_CORRECT|PPID|UID|EUID|SHLVL)$/;
var BASH_BUILTINS2 = new Set([".", ":", "[", "alias", "bg", "bind", "break", "builtin", "caller", "cd", "command", "compgen", "complete", "compopt", "continue", "declare", "dirs", "disown", "echo", "enable", "eval", "exec", "exit", "export", "false", "fc", "fg", "getopts", "hash", "help", "history", "jobs", "kill", "let", "local", "logout", "mapfile", "popd", "printf", "pushd", "pwd", "read", "readarray", "readonly", "return", "set", "shift", "shopt", "source", "suspend", "test", "times", "trap", "true", "type", "typeset", "ulimit", "umask", "unalias", "unset", "wait"]);
var NEUTRAL_BUILTINS = new Set(["cd", "true", ":", "exit", "pwd", "type", "umask"]);
function assignsNothing(text) {
  const words = braceExpand(text.replace(/\\\n/g, ""));
  return !!words && words.every((word) => !/\$\(\(|\$\[/.test(word) && ![...word.matchAll(/\$\{/g)].some((m) => !/^\$\{[A-Za-z_]\w*\}/.test(word.slice(m.index))));
}
function withoutSingleQuoted(text) {
  let out = "";
  let double = false;
  for (let i = 0;i < text.length; i++) {
    const c = text[i];
    if (c === "\\") {
      out += text.slice(i, i + 2);
      i++;
    } else if (c === '"') {
      double = !double;
      out += c;
    } else if (c === "'" && !double) {
      const close = text.indexOf("'", i + 1);
      if (close < 0)
        return text;
      out += "_";
      i = close;
    } else {
      out += c;
    }
  }
  return out;
}
function staysOneWord(word) {
  let quote = null;
  for (let i = 0;i < word.length; i++) {
    const c = word[i];
    if (quote === "'") {
      if (c === "'")
        quote = null;
    } else if (c === "\\") {
      i++;
    } else if (quote === '"') {
      if (c === '"')
        quote = null;
      else if (c === "$" && /^(?:@|\{@|\{[A-Za-z_][A-Za-z0-9_]*\[@\])/.test(word.slice(i + 1)))
        return false;
    } else if (c === "'" || c === '"') {
      quote = c;
    } else if ("$`*?[".includes(c)) {
      return false;
    }
  }
  return true;
}
function assignableName(name, steering) {
  return typeof name === "string" && /^[A-Za-z_]\w*$/.test(name) && !(name in process.env) && !steering.test(name) && !BASH_SPECIAL_NAME.test(name);
}
function stepEnvironmentProven(command, step, steering = SNOW_ENVIRONMENT_NAME, compounds = false, oneWord = new Set) {
  let script;
  try {
    script = parseShell(command);
  } catch {
    return false;
  }
  const words = (n) => [...n.prefix ?? [], ...n.suffix ?? []].map((w) => withoutSingleQuoted(String(w?.text ?? ""))).concat((n.redirects ?? []).flatMap((r) => [withoutSingleQuoted(String(r.target?.text ?? "")), String(r.content ?? "")]));
  const variableSafe = (name) => assignableName(name, steering);
  const assignmentSafe = (a) => a.type === "Assignment" && variableSafe(a.name) && a.index === undefined && a.array === undefined && assignsNothing(withoutSingleQuoted(String(a.text ?? "")));
  const quiet = (n) => (n.redirects ?? []).every((r) => [">", ">>", "&>", "&>>"].includes(r.operator ?? "") && r.target?.text === "/dev/null" || r.operator === ">&" && /^[12]$/.test(r.target?.text ?? ""));
  const runsNothing = (word) => {
    const text = withoutSingleQuoted(String(word ?? ""));
    return assignsNothing(text) && !/\$\(|`|[<>]\(/.test(text);
  };
  const nameOf = (n) => n.name?.text;
  const printing = (n) => n.type === "Command" && nameOf(n) === "echo" && !(n.prefix ?? []).length && quiet(n) && (n.suffix ?? []).every((w) => runsNothing(w?.text));
  const plainCommand = (n) => {
    const name = nameOf(n);
    return n.type === "Command" && !(n.prefix ?? []).length && quiet(n) && (n.suffix ?? []).every((w) => runsNothing(w?.text)) && !!name && /^[A-Za-z0-9_./+@%:,-]+$/.test(name) && (!BASH_BUILTINS2.has(name) || name === "true" || name === ":");
  };
  const loop = (st) => {
    const n = st.command;
    return n?.type === "For" && quiet(st) && variableSafe(n.name?.text) && Array.isArray(n.wordlist) && n.wordlist.length > 0 && n.wordlist.every((w) => runsNothing(w?.text)) && n.body?.type === "CompoundList" && (n.body.commands ?? []).every((b) => quiet(b) && !!b.command && (printing(b.command) || plainCommand(b.command)));
  };
  const neutral = (n) => {
    if (n.type === "Pipeline")
      return (n.commands?.length ?? 0) > 1;
    if (n.type === "AndOr")
      return (n.commands ?? []).every(neutral);
    if (n.type === "TestCommand")
      return testReadsOnly(n.expression);
    if (n.type !== "Command")
      return false;
    if (printing(n))
      return true;
    const name = nameOf(n);
    const args = (n.suffix ?? []).map((w) => String(w?.text ?? ""));
    const literal = (a) => staysOneWord(a) && !/[$`]/.test(withoutSingleQuoted(a));
    const data = (a) => compounds ? assignsNothing(withoutSingleQuoted(a)) : runsNothing(a);
    if (name === "echo" && compounds)
      return !(n.prefix ?? []).length && quiet(n) && args.every(data);
    if (name === "printf") {
      return !(n.prefix ?? []).length && quiet(n) && args.length > 0 && literal(args[0]) && !shellUnquote(args[0]).startsWith("-") && !/%[^a-zA-Z%]*n/.test(shellUnquote(args[0])) && args.slice(1).every(data);
    }
    if (name === "[" || name === "test") {
      if ((n.prefix ?? []).length || !quiet(n))
        return false;
      if (args.every((a) => literal(a) && shellUnquote(a) !== "-v"))
        return true;
      const words = name === "[" ? shellUnquote(args.at(-1) ?? "") === "]" ? args.slice(0, -1) : null : args;
      const quoted = (a) => /^"[^"]*"$/.test(a) && runsNothing(a);
      const operand = (a) => quoted(a) || literal(a) && shellUnquote(a) !== "-v";
      if (words && words.length > 1 && literal(words[0]) && shellUnquote(words[0]) === "!")
        words.shift();
      if (!words)
        return false;
      if (words.length === 2)
        return literal(words[0]) && /^-[bcdefghknprstuwxzGLNOS]$/.test(shellUnquote(words[0])) && operand(words[1]);
      return words.length === 3 && literal(words[1]) && /^(?:=|==|!=|<|>|-(?:eq|ne|lt|le|gt|ge|nt|ot|ef))$/.test(shellUnquote(words[1])) && operand(words[0]) && operand(words[2]);
    }
    if (name === "export") {
      return PG_DIRECT_CLIENTS.has(step.name) && !(n.prefix ?? []).length && quiet(n) && args.length > 0 && args.every((a) => /^PGPASSWORD=/.test(a) && assignsNothing(withoutSingleQuoted(a)));
    }
    if (name === "set") {
      return !(n.prefix ?? []).length && !(n.redirects ?? []).length && setsOnlyErrorOptions((n.suffix ?? []).map((w) => String(w?.text ?? "")));
    }
    if (!(n.prefix ?? []).every(assignmentSafe))
      return false;
    const neutralName = name === undefined || /^[A-Za-z0-9_./+@%:,-]+$/.test(name) && (!BASH_BUILTINS2.has(name) || NEUTRAL_BUILTINS.has(name));
    return neutralName && words(n).every(assignsNothing);
  };
  const testReadsOnly = (e) => {
    const t = e;
    if (!t)
      return false;
    if (t.type === "TestNot" || t.type === "TestGroup")
      return testReadsOnly(t.operand ?? t.expression);
    if (t.type === "TestAnd" || t.type === "TestOr" || t.type === "TestLogical")
      return testReadsOnly(t.left) && testReadsOnly(t.right);
    const word = (w) => w !== undefined && runsNothing(w.text);
    if (t.type === "TestUnary")
      return /^-[abcdefghknprstuwxzGLNOS]$/.test(t.operator ?? "") && word(t.operand);
    if (t.type === "TestBinary")
      return /^(?:=|==|!=|=~|<|>|-nt|-ot|-ef)$/.test(t.operator ?? "") && word(t.left) && word(t.right);
    return false;
  };
  const expandsSafely = (n) => (n.redirects ?? []).every((r) => assignsNothing(withoutSingleQuoted(String(r.target?.text ?? ""))) && assignsNothing(String(r.content ?? "")));
  const sequence = (list) => {
    const statements = list.map((st) => st.command ?? st);
    const at = statements.findIndex(holds);
    return at >= 0 && list.slice(0, at).every((st, i) => expandsSafely(st) && (loop(st) || neutral(statements[i]))) && expandsSafely(list[at]) && expandsSafely(statements[at]) && reaches(statements[at]);
  };
  const holds = (n) => typeof n.pos === "number" && typeof n.end === "number" && n.pos <= step.pos && step.pos < n.end;
  const reaches = (n) => {
    if (n.type === "Command") {
      return n.pos === step.pos && words(n).every(assignsNothing) && (n.suffix ?? []).every((w) => staysOneWord(String(w?.text ?? "")) || [...oneWord].some((v) => ["$" + v, "${" + v + "}"].includes(String(w?.text))));
    }
    if (n.type === "Pipeline") {
      return (n.commands ?? []).some((st) => {
        const c = st.command ?? st;
        return (c.type === "Command" || compounds) && holds(c) && expandsSafely(st) && expandsSafely(c) && reaches(c);
      });
    }
    if (!quiet(n))
      return false;
    const body = n.body;
    if (!compounds)
      return n.type === "AndOr" && andOr(n);
    if ((n.type === "Subshell" || n.type === "BraceGroup") && body?.type === "CompoundList")
      return sequence(body.commands ?? []);
    if (n.type === "If") {
      const branches = n;
      if (!branches.clause || holds(branches.clause))
        return false;
      const branch = [branches.then, branches.else].find((b) => b && holds(b));
      if (!branch || !(branches.clause.commands ?? []).every((st) => neutral(st.command ?? st)))
        return false;
      return branch.type === "If" ? reaches(branch) : sequence(branch.commands ?? []);
    }
    return n.type === "AndOr" && andOr(n);
  };
  const andOr = (n) => {
    const members = n.commands ?? [];
    const at = members.findIndex(holds);
    return at >= 0 && members.slice(0, at).every(neutral) && reaches(members[at]);
  };
  if (step.pos === undefined)
    return false;
  const namesDescriptor = (node) => !!node && typeof node === "object" && (node.variableName !== undefined || Object.values(node).some(namesDescriptor));
  if (namesDescriptor(script))
    return false;
  return sequence(script.commands ?? []);
}
function renderEnvironmentProven(cmd, line) {
  return line !== undefined && stepEnvironmentProven(line, cmd, RENDER_ENVIRONMENT_NAME, true);
}
function trustedLoginConnection(cmd) {
  let connection = null;
  for (let i = 1;i < cmd.args.length; i++) {
    const a = cmd.args[i];
    const [flag, inline] = a.startsWith("--") && a.includes("=") ? [a.slice(0, a.indexOf("=")), a.slice(a.indexOf("=") + 1)] : /^-[fDo]./.test(a) ? [a.slice(0, 2), a.slice(2)] : [a, undefined];
    if (TRUSTED_LOGIN_BARE_FLAGS.has(flag) && inline === undefined)
      continue;
    if (!TRUSTED_LOGIN_VALUE_FLAGS.has(flag))
      return null;
    const value = inline ?? cmd.args[++i];
    if (value === undefined)
      return null;
    if (flag === "-c" || flag === "--connection") {
      if (connection !== null || !SNOWFLAKE_NAME_RE.test(value))
        return null;
      connection = value;
    }
  }
  return connection;
}
var DEV_ONLY_LOGIN = "dev-only login";
var SNOW_TRANSACTION_BEGIN = /^BEGIN\s+(?:TRANSACTION|WORK)(?:\s+NAME\s*(?:[A-Za-z_][\w$]*|"[^"\n]*"))?$/i;
var SNOW_BLOCK_BEGIN = /\bBEGIN\b/i;
var SNOW_INDIRECT_SQL = /[$&]|<%|\{#|\bIDENTIFIER\s*\(|\bEXECUTE\b|\bDECLARE\b|\bCALL\b|(?=D)(?<=^\s*)DO\b|[!\\]\w/im;
function snowBlockBegin(texts) {
  return texts.some((text) => {
    const { skeleton, openAt } = sqlSkeleton(text);
    if (openAt >= 0)
      return SNOW_BLOCK_BEGIN.test(text);
    return skeleton.split(";").some((statement) => SNOW_BLOCK_BEGIN.test(statement) && !SNOW_TRANSACTION_BEGIN.test(statement.trim()));
  });
}
function shellExpandable(text) {
  let out = "";
  let double = false;
  for (let i = 0;i < text.length; i++) {
    const c = text[i];
    if (c === "\\") {
      out += i + 1 < text.length ? "  " : " ";
      i++;
    } else if (c === '"') {
      double = !double;
      out += c;
    } else if (!double && (c === "'" || c === "$" && text[i + 1] === "'")) {
      let close = c === "$" ? i + 2 : i + 1;
      while (close < text.length && text[close] !== "'")
        close += c === "$" && text[close] === "\\" ? 2 : 1;
      close = Math.min(close, text.length - 1);
      out += " ".repeat(close - i + 1);
      i = close;
    } else {
      out += c;
    }
  }
  return out;
}
function snowLineVariables(step, command, anyUse = false) {
  let script;
  try {
    script = parseShell(command);
  } catch {
    return null;
  }
  const assignments = [];
  const statements = script.commands ?? [];
  const at = statements.findIndex((st) => step.pos !== undefined && st.pos <= step.pos && step.pos < st.end);
  const after = at < 0 ? Infinity : statements[at].end;
  collectAssignmentNodes(at < 0 ? script : statements.slice(0, at + 1), assignments);
  const names = new Set;
  const checked = () => changesShellState(command, (name) => names.has(name), after) ? null : names;
  if (!assignments.length)
    return checked();
  const own = statements.find((st) => st.command?.type === "Command" && st.command.pos === step.pos)?.command;
  if (!own || step.pos === undefined)
    return null;
  const suffix = own.suffix ?? [];
  const paths = suffix.filter((_, i) => /^(?:-f|--filename)$/.test(suffix[i - 1]?.text ?? ""));
  const read = [];
  const expandable = shellExpandable(command);
  for (const r of own.redirects ?? []) {
    if (r.target && [">", ">>", ">|", "&>", "&>>"].includes(r.operator ?? ""))
      read.push([r.target.pos, r.target.end]);
  }
  for (const a of assignments) {
    const name = a.name;
    if (!assignableName(name, SNOW_ENVIRONMENT_NAME) || SNOW_CONNECTOR_NAME.test(name) || names.has(name) || a.append || a.index !== undefined || a.array !== undefined)
      return null;
    names.add(name);
    const holder = statements.find((st) => st.pos <= a.pos && a.pos < st.end);
    const set = holder?.command;
    if (!holder || holder.background || holder.end > own.pos || set?.type !== "Command" || set.name !== undefined || (set.suffix ?? []).length || !(set.prefix ?? []).includes(a))
      return null;
    const value = String(a.text ?? "").slice(name.length + 1);
    if (!/^[\w./@%+,:=-]+$/.test(/^(['"])(.*)\1$/.exec(value)?.[2] ?? value))
      return null;
    const mention = new RegExp("\\$\\{?[#!]?" + name + "(?!\\w)");
    const exact = (w) => ["$" + name, "${" + name + "}"].some((e) => w.text === e || w.text === `"${e}"`);
    if (paths.some((w) => mention.test(String(w.text ?? "")) && !exact(w)))
      return null;
    if (anyUse)
      continue;
    const spans = [...read, ...paths.filter(exact).map((w) => [w.pos, w.end])];
    const uses = [...expandable.matchAll(new RegExp(mention.source, "g"))];
    if (!uses.length || uses.some((u) => !spans.some(([start, end]) => start <= u.index && u.index < end)))
      return null;
  }
  return checked();
}
function plainSnowSql(cmd, commands, command, files = false, shapes = false, waive = {}) {
  if (cmd.name !== "snow" || cmd.args[0] !== "sql" || cmd.snowConfigFile !== undefined)
    return null;
  if ((cmd.env ?? []).length || cmd.chdir !== undefined || !SNOW_UNDER_SAFE_WRAPPERS_RE.test(cmd.raw))
    return null;
  if (Object.keys(process.env).some((k) => k.toUpperCase().startsWith("SNOWFLAKE_")))
    return null;
  const variables = shapes ? snowLineVariables(cmd, command, waive.variables) : new Set;
  if (variables === null || commands.some((c) => ENVIRONMENT_CHANGERS.has(c.name) || setsVariableByOption(c)) || !shapes && changesShellState(command))
    return null;
  if (!stepEnvironmentProven(command, cmd, SNOW_ENVIRONMENT_NAME, true, variables))
    return null;
  let connection;
  for (let i = 1;i < cmd.args.length; i++) {
    const a = cmd.args[i];
    const [flag, inline] = a.startsWith("--") && a.includes("=") ? [a.slice(0, a.indexOf("=")), a.slice(a.indexOf("=") + 1)] : [a, undefined];
    if (SNOW_SQL_BARE_FLAGS.has(flag) && inline === undefined)
      continue;
    if (!SNOW_SQL_VALUE_FLAGS.has(flag) && !(files && (flag === "-f" || flag === "--filename")))
      return null;
    const value = inline ?? cmd.args[++i];
    if (value === undefined)
      return null;
    if (flag === "-c" || flag === "--connection") {
      if (connection !== undefined || !SNOWFLAKE_NAME_RE.test(value))
        return null;
      connection = value;
    }
  }
  if (connection === undefined || snowTemplating(cmd).some((t) => t !== "NONE"))
    return null;
  if (cmd.stdinTexts?.length || cmd.stdinFiles?.length)
    return null;
  const input = sqlInputFor(cmd);
  if (input.unreadable)
    return null;
  const paths = new Set([...variables].flatMap((v) => ["$" + v, "${" + v + "}"]));
  const texts = [];
  for (const arg of input.texts) {
    if (paths.has(arg))
      continue;
    if (!splitsLikeSnow(arg))
      return null;
    const text = shapes && arg.includes("--") ? sqlSkeleton(arg, false, false, true).skeleton : arg;
    if (SNOW_INDIRECT_SQL.test(text))
      return null;
    texts.push(text);
  }
  if (!waive.scripting && (shapes ? snowBlockBegin(texts) : texts.some((t) => SNOW_BLOCK_BEGIN.test(t))))
    return null;
  return { connection, texts };
}
function standingGrantOf(cmd, commands, command) {
  const scope = currentDevScope();
  const grants = scope?.standingGrants;
  if (!grants)
    return null;
  const plain = plainSnowSql(cmd, commands, command, true);
  const held = new Set(plain ? grants[plain.connection] ?? [] : []);
  if (!plain || !held.size)
    return null;
  const own = new Set(scope?.ownRoles?.[plain.connection] ?? []);
  const SHARE_EGRESS_LABELS = new Set(["a share", "a grant to a share", "a reader account"]);
  const used = new Set;
  const covers = (text, skeleton, depth) => {
    if (findDestructiveSqlStatement(text))
      return false;
    const egress = egressIn(text);
    if (egress === "unreadable")
      return false;
    if (egress && !SHARE_EGRESS_LABELS.has(egress.pattern))
      return false;
    if (!egress && !writeStatements(text).length)
      return true;
    const classes = standingGrantClasses(skeleton);
    if (classes?.every((c) => held.has(c))) {
      for (const c of classes)
        used.add(c);
      return true;
    }
    if (!held.has("account-admin") || !accountAdminStatement(skeleton))
      return false;
    if (/^\s*(?:CREATE|ALTER)\s+(?:OR\s+REPLACE\s+)?TASK\b/i.test(skeleton)) {
      const body = taskBody(text, skeleton);
      if (!body && /^\s*CREATE\b/i.test(skeleton))
        return false;
      if (body && (depth > 0 || !covers(body.text, body.skeleton, depth + 1)))
        return false;
    }
    used.add("account-admin");
    return true;
  };
  for (const arg of plain.texts) {
    for (const { text, skeleton } of sqlStatements(arg)) {
      if (!skeleton.trim())
        continue;
      const role = /^\s*USE\s+ROLE\s+(?:"([^"]+)"|([A-Za-z_][A-Za-z0-9_$]*))\s*;?\s*$/i.exec(text);
      if (role && /^\s*USE\s+ROLE\b/i.test(skeleton) && own.has(role[1] ?? role[2].toUpperCase()))
        continue;
      if (/^\s*USE\s+(?:SECONDARY\s+)?ROLES?\b/i.test(skeleton))
        return null;
      if (!covers(text, skeleton, 0))
        return null;
    }
  }
  return used.size ? `standing grant ${[...used].join(", ")} on snowflake connection ${plain.connection}` : null;
}
function devScopeTargetOf(cmd, commands, command, topLevel = true, waive = {}) {
  if (cmd.name === "render")
    return topLevel && renderEnvironmentProven(cmd, command) ? renderDevTarget(cmd) : null;
  if (cmd.name !== "snow" || cmd.args[0] !== "sql" || cmd.snowConfigFile !== undefined)
    return null;
  const scope = currentDevScope();
  if (!scope)
    return null;
  if ((cmd.env ?? []).length || cmd.chdir !== undefined || !SNOW_UNDER_SAFE_WRAPPERS_RE.test(cmd.raw))
    return null;
  if (Object.keys(process.env).some((k) => k.toUpperCase().startsWith("SNOWFLAKE_")))
    return null;
  const changers = commands.filter((c) => ENVIRONMENT_CHANGERS.has(c.name) || setsVariableByOption(c));
  if (!changers.every((c) => c.name === "set" && !c.env?.length && setsOnlyErrorOptions(c.args)))
    return null;
  const trusted = topLevel ? trustedLoginConnection(cmd) : null;
  const trustedEntry = trusted === null ? undefined : scope.snowflake.find((e) => e.connection === trusted);
  if (trustedEntry && !trustedEntry.connection.includes(".") && stepEnvironmentProven(command, cmd) && trustedDevLogin(snowConnectionSection(trustedEntry.connection), snowConnectionsFile(), trustedEntry.login)) {
    return `snowflake connection ${trustedEntry.connection}, ${DEV_ONLY_LOGIN} ${trustedEntry.login.user}`;
  }
  const plain = plainSnowSql(cmd, commands, command, true, true, waive);
  const entry = plain && scope.snowflake.find((e) => e.connection === plain.connection);
  if (!plain || !entry)
    return null;
  const fromFile = cmd.args.some((a) => /^(?:-f|--filename)(?:=|$)/.test(a));
  if (fromFile && plain.texts.some((t) => findDestructiveSqlStatement(t)))
    return null;
  const allowed = new Set(entry.databases.map((d) => d.toUpperCase()));
  let matched = false;
  for (const arg of plain.texts) {
    const destructive = findDestructiveSqlStatement(arg) ? destructiveStatements(arg) : [];
    const writes = writeStatements(arg).filter((w) => !destructive.some((d) => d.text === w.text));
    if (!destructive.length && !writes.length && !findDestructiveSqlStatement(arg))
      continue;
    for (const st of [...destructive, ...writes]) {
      const target = destructive.includes(st) ? statementTarget(st.pattern, st.statement) : writeTarget(st.text);
      if (!target || !devStatementTargets(st, target, allowed))
        return null;
      if (/\bPURGE\s*=\s*TRUE\b/i.test(st.skeleton) && !COPY_VALIDATION_ONLY.test(topLevelOf(st.skeleton)))
        return null;
      const ident = String.raw`(?:"[^"]*"|[^\s".;]+)(?:\.(?:"[^"]*"|[^\s".;]+))*`;
      const pauses = target.kind === "alert" && new RegExp(String.raw`^\s*ALTER\s+ALERT\s+(?:IF\s+EXISTS\s+)?${ident}\s+(?:SUSPEND|RESUME)\s*;?\s*$`, "i").test(st.skeleton) || target.kind === "pipe" && new RegExp(String.raw`^\s*ALTER\s+PIPE\s+(?:IF\s+EXISTS\s+)?${ident}\s+SET\s+PIPE_EXECUTION_PAUSED\s*=\s*(?:TRUE|FALSE)\s*;?\s*$`, "i").test(st.skeleton);
      if (!pauses && /^(?:task|alert|pipe)$/.test(target.kind) && /^\s*(?:CREATE|ALTER)\b/i.test(st.skeleton)) {
        if (/\bRESUME\s*;?\s*$/i.test(st.skeleton))
          return null;
        const body = target.kind === "task" ? taskBody(st.text, st.skeleton) : null;
        if (!body && (target.kind !== "task" || /^\s*CREATE\b/i.test(st.skeleton) || /\bMODIFY\b/i.test(st.skeleton)))
          return null;
        if (body) {
          if (egressIn(body.text))
            return null;
          for (const w of [...destructiveStatements(body.text), ...writeStatements(body.text)]) {
            const inner = bodyTarget(w.text);
            if (!inner || /^(?:task|alert|pipe)$/.test(inner.kind) || !devStatementTargets(w, inner, allowed))
              return null;
          }
        }
      }
      matched = true;
    }
  }
  return matched ? `snowflake connection ${entry.connection}, database ${entry.databases.join("/")}` : null;
}
var SNOW_DEV_HOLD = "Held on dev Snowflake connection";
function snowSqlReason(reason) {
  return reason.startsWith(`Snowflake ${SQL_WRITE} (`) || reason.startsWith("Destructive Snowflake SQL detected (");
}
function snowDevHoldReason(cmd, commands, command, reason) {
  if (cmd.name !== "snow" || cmd.args[0] !== "sql" || sqlEgressOf(cmd))
    return reason;
  if (!snowSqlReason(reason) || onProduction({ cmd, reason, outer: cmd }))
    return reason;
  const waived = { variables: true, scripting: true };
  const plain = plainSnowSql(cmd, commands, command, true, true, waived);
  if (!plain || devScopeTargetOf(cmd, commands, command, true, waived) === null)
    return reason;
  const variables = snowLineVariables(cmd, command) === null ? [...snowLineVariables(cmd, command, true) ?? []] : [];
  const held = [];
  if (variables.length) {
    held.push(`the line sets ${variables.map(code).join(", ")}, and a dev step runs without approval only when each variable the line sets ` + "is used just as its -f path or the file its output goes to. Drop the assignment, write the value out, " + `or use the variable only there (F=/path/query.sql; snow sql -c ${plain.connection} -f "$F" > "$F.out.json")`);
  }
  if (snowBlockBegin(plain.texts)) {
    held.push("its SQL has a bare BEGIN, which can open a Snowflake Scripting block, and a block always needs approval. " + "If the statements need no block, open the transaction with BEGIN TRANSACTION (or START TRANSACTION) and end it with COMMIT; " + "then it runs without approval when every write is in a listed dev database");
  }
  return held.length ? `${SNOW_DEV_HOLD} ${plain.connection}: ${held.join(". Also, ")}.` : reason;
}
function readOr(read, gone) {
  try {
    return read();
  } catch (e) {
    return e.code === "ENOENT" ? gone : null;
  }
}
var LIVE_LOCAL_PG_HOST = {
  platform: process.platform,
  env: process.env,
  readFile: (p) => readOr(() => readFileSync3(p, "utf-8"), null),
  readDir: (p) => readOr(() => readdirSync(p), []),
  readLink: (p) => readOr(() => readlinkSync2(p), "")
};
var PG_CLIENT_UNDER_SAFE_WRAPPERS_RE = Object.fromEntries(["psql", "dropdb", "pg_restore"].map((name) => [name, new RegExp(`${SAFE_WRAPPERS_PREFIX}(?:/[^\\s'"$\`\\\\]*/)?${name}\\s`)]));
var LOCAL_PG_LINE_COMMANDS = new Set(["cd", "pushd", "popd", "echo", "cat", "head", "tail", "grep", "wc", "true"]);
var LIBPQ_REDIRECT_ENV = ["PGHOSTADDR", "PGSERVICE", "PGSERVICEFILE", "PGSYSCONFDIR", "POSIXLY_CORRECT"];
var FILE_WRITE_REDIRECTS = new Set([">", ">>", ">|", "&>", "&>>", "<>"]);
var LINE_EXPANSION_RE = /[$`]|[<>]\(/;
var PLAIN_LINE_NODES = new Set(["Script", "Statement", "Command", "Pipeline", "AndOr"]);
var PSQL_SHORT_FLAGS = "XqtA1eabEnwWx";
var SCRATCH_PG_LONG_FLAGS = new Set(["--no-psqlrc", "--quiet", "--tuples-only", "--no-align", "--single-transaction", "--echo-queries", "--echo-all", "--echo-errors", "--echo-hidden", "--no-readline", "--no-password", "--expanded", "--csv"]);
var PSQL_SHORT_VALUES = { c: "--command", d: "--dbname", h: "--host", p: "--port", U: "--username", v: "--set" };
var PSQL_LONG_FLAGS = new Set(["--no-psqlrc", "--quiet", "--tuples-only", "--no-align", "--single-transaction", "--echo-queries", "--echo-all", "--echo-errors", "--echo-hidden", "--no-readline", "--no-password", "--password", "--expanded", "--csv"]);
var PSQL_LONG_VALUES = new Set(["--command", "--dbname", "--host", "--port", "--username", "--set", "--variable"]);
var DROPDB_SHORT_FLAGS = "eifwW";
var DROPDB_SHORT_VALUES = { h: "--host", p: "--port", U: "--username" };
var DROPDB_LONG_FLAGS = new Set(["--echo", "--interactive", "--force", "--no-password", "--password", "--if-exists"]);
var DROPDB_LONG_VALUES = new Set(["--host", "--port", "--username"]);
function isLiteralShellWord(text) {
  for (let i = 0;i < text.length; i++) {
    if (text[i] === "'") {
      i = text.indexOf("'", i + 1);
      if (i < 0)
        return false;
    } else if (text[i] === '"') {
      const end = text.indexOf('"', i + 1);
      if (end < 0 || /[$`\\]/.test(text.slice(i + 1, end)))
        return false;
      i = end;
    } else if ("$`\\*?[{~()".includes(text[i])) {
      return false;
    }
  }
  return true;
}
function writtenArgs(cmd) {
  const script = cmd.script;
  if (cmd.pos === undefined || !script || cmd.argsAreValues)
    return null;
  script.view ??= viewShell(script.command);
  const texts = script.view.commandAt(cmd.pos)?.argTexts;
  return texts && texts.length >= cmd.args.length ? texts.slice(texts.length - cmd.args.length) : null;
}
function isPlainLine(command) {
  const plain = (node) => {
    if (!node || typeof node !== "object")
      return true;
    if (Array.isArray(node))
      return node.every(plain);
    const type = node.type;
    return (typeof type !== "string" || PLAIN_LINE_NODES.has(type)) && Object.values(node).every(plain);
  };
  try {
    return plain(parseShell(command));
  } catch {
    return false;
  }
}
function mayWriteFiles(command) {
  const writes = (node) => {
    if (!node || typeof node !== "object")
      return false;
    if (Array.isArray(node))
      return node.some(writes);
    const r = node;
    if (typeof r.operator === "string" && r.target) {
      const target = r.target.value;
      if (FILE_WRITE_REDIRECTS.has(r.operator) && target !== "/dev/null")
        return true;
      if (r.operator === ">&" && !(typeof target === "string" && /^\d+$/.test(target)))
        return true;
    }
    return Object.values(node).some(writes);
  };
  try {
    return writes(parseShell(command));
  } catch {
    return true;
  }
}
function psqlTarget(args, files = false) {
  const last = new Map;
  const positionals = [];
  let commands = 0;
  let noPsqlrc = false;
  const take = (option, value) => {
    if (option === "--command" || option === "--file")
      commands++;
    else
      last.set(option, value);
  };
  for (let i = 0;i < args.length; i++) {
    const a = args[i];
    if (a === "--") {
      positionals.push(...args.slice(i + 1));
      break;
    }
    if (a.startsWith("--")) {
      const eq = a.indexOf("=");
      const option = eq < 0 ? a : a.slice(0, eq);
      if (eq < 0 && PSQL_LONG_FLAGS.has(option)) {
        if (option === "--no-psqlrc")
          noPsqlrc = true;
        continue;
      }
      const value = eq < 0 ? args[++i] : a.slice(eq + 1);
      if (!(PSQL_LONG_VALUES.has(option) || files && option === "--file") || value === undefined)
        return null;
      take(option, value);
      continue;
    }
    if (a.length > 1 && a.startsWith("-")) {
      for (let j = 1;j < a.length; j++) {
        if (PSQL_SHORT_FLAGS.includes(a[j])) {
          if (a[j] === "X")
            noPsqlrc = true;
          continue;
        }
        const option = PSQL_SHORT_VALUES[a[j]] ?? (files && a[j] === "f" ? "--file" : undefined);
        const value = j + 1 < a.length ? a.slice(j + 1) : args[++i];
        if (!option || value === undefined)
          return null;
        take(option, value);
        break;
      }
      continue;
    }
    positionals.push(a);
  }
  if (commands === 0)
    return null;
  const dbname = last.get("--dbname") ?? positionals[0];
  if (dbname !== undefined && (dbname.includes("=") || /^postgres(?:ql)?:\/\//.test(dbname)))
    return null;
  return { host: last.get("--host"), port: last.get("--port"), noPsqlrc };
}
function dropdbTarget(args) {
  const last = new Map;
  const positionals = [];
  for (let i = 0;i < args.length; i++) {
    const a = args[i];
    if (a === "--") {
      positionals.push(...args.slice(i + 1));
      break;
    }
    if (a.startsWith("--")) {
      const eq = a.indexOf("=");
      const option = eq < 0 ? a : a.slice(0, eq);
      if (eq < 0 && DROPDB_LONG_FLAGS.has(option))
        continue;
      const value = eq < 0 ? args[++i] : a.slice(eq + 1);
      if (!DROPDB_LONG_VALUES.has(option) || value === undefined)
        return null;
      last.set(option, value);
      continue;
    }
    if (a.length > 1 && a.startsWith("-")) {
      for (let j = 1;j < a.length; j++) {
        if (DROPDB_SHORT_FLAGS.includes(a[j]))
          continue;
        const option = DROPDB_SHORT_VALUES[a[j]];
        const value = j + 1 < a.length ? a.slice(j + 1) : args[++i];
        if (!option || value === undefined)
          return null;
        last.set(option, value);
        break;
      }
      continue;
    }
    positionals.push(a);
  }
  if (positionals.length !== 1 || !/^[A-Za-z0-9_.-]+$/.test(positionals[0]))
    return null;
  return { host: last.get("--host"), port: last.get("--port"), noPsqlrc: true };
}
function procNetAddress(hex) {
  if (endianness() === "BE")
    return hex.toLowerCase();
  return (hex.match(/.{8}/g) ?? []).map((w) => w.match(/../g).reverse().join("")).join("").toLowerCase();
}
var LOOPBACK_LISTENERS = {
  "127.0.0.1": [
    ["/proc/net/tcp", new Set(["7f000001", "00000000"])],
    ["/proc/net/tcp6", new Set(["0".repeat(32), "00000000000000000000ffff00000000", "00000000000000000000ffff7f000001"])]
  ],
  "::1": [["/proc/net/tcp6", new Set(["0".repeat(31) + "1", "0".repeat(32)])]]
};
function tcpListenerInodes(host, address, port) {
  const inodes = [];
  for (const [file, accepts] of LOOPBACK_LISTENERS[address]) {
    const table = host.readFile(file);
    if (table === null)
      return null;
    for (const line of table.split(`
`).slice(1)) {
      const f = line.trim().split(/\s+/);
      const local = f[1]?.match(/^([0-9A-Fa-f]+):([0-9A-Fa-f]{4})$/);
      if (!local || f[3] !== "0A" || parseInt(local[2], 16) !== port)
        continue;
      if (accepts.has(procNetAddress(local[1])))
        inodes.push(f[9]);
    }
  }
  return inodes;
}
function unixListenerInodes(host, path) {
  const table = host.readFile("/proc/net/unix");
  if (table === null)
    return null;
  const inodes = [];
  for (const line of table.split(`
`).slice(1)) {
    const m = line.match(/^\s*[0-9A-Fa-f]+:\s+\S+\s+\S+\s+([0-9A-Fa-f]+)\s+\S+\s+\S+\s+(\d+)\s(.*)$/);
    if (m && m[3] === path && (parseInt(m[1], 16) & 65536) !== 0)
      inodes.push(m[2]);
  }
  return inodes;
}
function socketHolders(host, inodes) {
  const pids = host.readDir("/proc");
  if (pids === null)
    return null;
  const holders = new Map;
  for (const pid of pids.filter((p) => /^\d+$/.test(p))) {
    const fds = host.readDir(`/proc/${pid}/fd`);
    if (fds === null)
      return null;
    for (const fd of fds) {
      const link = host.readLink(`/proc/${pid}/fd/${fd}`);
      if (link === null)
        return null;
      const inode = link.match(/^socket:\[(\d+)\]$/)?.[1];
      if (inode && inodes.has(inode))
        holders.set(inode, [...holders.get(inode) ?? [], pid]);
    }
  }
  return holders;
}
function isPostgresProcess(host, pid) {
  if (host.readFile(`/proc/${pid}/comm`)?.trim() === "postgres")
    return true;
  const exe = host.readLink(`/proc/${pid}/exe`);
  return exe !== null && basename2(exe.replace(/ \(deleted\)$/, "")) === "postgres";
}
var SCRATCH_PG_HBA_RE = /^# scratch-pg: only the scratch role logs in\nlocal all ((?!(?:all|sameuser|samerole|samegroup|replication|public|none)\b)[a-z_][a-z0-9_]{0,62}) trust\nhost all \1 127\.0\.0\.1\/32 trust\nlocal all all reject\nhost all all all reject\n$/;
function scratchDataDir(host, pid) {
  const cwd = host.readLink(`/proc/${pid}/cwd`);
  if (!cwd?.startsWith("/tmp/") || basename2(cwd) !== "data")
    return null;
  const role = host.readFile(`${cwd}/pg_hba.conf`)?.match(SCRATCH_PG_HBA_RE)?.[1];
  if (!role)
    return null;
  const state = host.readFile(`${dirname4(cwd)}/state`);
  return state?.split(`
`).includes(`role=${role}`) ? cwd : null;
}
function postgresListening(host, endpoint, inodes) {
  if (!inodes?.length || inodes.some((i) => !/^[1-9]\d*$/.test(i)))
    return null;
  const holders = socketHolders(host, new Set(inodes));
  if (!holders)
    return null;
  const pids = new Set;
  const dataDirs = new Set;
  for (const inode of inodes) {
    const held = holders.get(inode);
    if (!held?.length)
      return null;
    for (const pid of held) {
      const dataDir = isPostgresProcess(host, pid) ? scratchDataDir(host, pid) : null;
      if (!dataDir)
        return null;
      pids.add(pid);
      dataDirs.add(dataDir);
    }
  }
  return `${endpoint} (postgres pid ${[...pids].join(", ")}, data ${[...dataDirs].join(", ")})`;
}
function localPgTargetOf(cmd, commands, command, host = LIVE_LOCAL_PG_HOST, assumeNoPsqlrc = false) {
  const underWrappers = PG_CLIENT_UNDER_SAFE_WRAPPERS_RE[cmd.name];
  if (!underWrappers || host.platform !== "linux")
    return null;
  if ((cmd.env ?? []).length || cmd.chdir !== undefined || !underWrappers.test(cmd.raw))
    return null;
  const plain = (c) => LOCAL_PG_LINE_COMMANDS.has(c.name) && (c.raw === c.name || c.raw.startsWith(`${c.name} `));
  if (!commands.every((c) => c === cmd || plain(c)) || LINE_EXPANSION_RE.test(command))
    return null;
  if (!isPlainLine(command) || mayWriteFiles(command))
    return null;
  if (LIBPQ_REDIRECT_ENV.some((k) => host.env[k] !== undefined))
    return null;
  const written = writtenArgs(cmd);
  if (!written || !written.every(isLiteralShellWord) || cmd.args.some((a) => a.includes("\\")))
    return null;
  const target = cmd.name === "psql" ? psqlTarget(cmd.args) : cmd.name === "dropdb" ? dropdbTarget(cmd.args) : pgRestoreWrites(cmd.args) ? pgRestoreTarget(cmd.args) : null;
  if (!target || !target.noPsqlrc && !assumeNoPsqlrc)
    return null;
  if (!target.host || !target.port || !/^\d{1,5}$/.test(target.port))
    return null;
  const port = Number(target.port);
  if (port < 1 || port > 65535)
    return null;
  if (target.host.startsWith("/")) {
    const dir = target.host.replace(/(.)\/+$/, "$1");
    if (dir !== "/tmp" && !dir.startsWith("/tmp/") || dir.includes(",") || pathNormalize(dir) !== dir)
      return null;
    const socket = `${dir}/.s.PGSQL.${port}`;
    return postgresListening(host, socket, unixListenerInodes(host, socket));
  }
  if (target.host !== "127.0.0.1" && target.host !== "::1")
    return null;
  return postgresListening(host, `${target.host}:${port}`, tcpListenerInodes(host, target.host, port));
}
var SYSTEM_REDIS_EXES = new Set(["/usr/bin/redis-server", "/usr/bin/redis-check-rdb", "/usr/local/bin/redis-server"]);
var LOOPBACK_ONLY_ADDRESSES = {
  "/proc/net/tcp": new Set(["7f000001"]),
  "/proc/net/tcp6": new Set(["0".repeat(31) + "1", "00000000000000000000ffff7f000001"])
};
function redisFlushTarget(args) {
  let host = "127.0.0.1";
  let port;
  let i = 0;
  for (;i < args.length && args[i].startsWith("-"); i += 2) {
    const value = args[i + 1];
    if (value === undefined)
      return null;
    if (args[i] === "-h")
      host = value;
    else if (args[i] === "-p")
      port = value;
    else if (args[i] !== "-n" || !/^\d{1,5}$/.test(value))
      return null;
  }
  const rest = args.slice(i).map((a) => a.toUpperCase());
  if (!["FLUSHALL", "FLUSHDB"].includes(rest[0]) || rest.length > 2 || rest[1] && !["ASYNC", "SYNC"].includes(rest[1]))
    return null;
  if (host !== "127.0.0.1" && host !== "::1" || !port || !/^\d{1,5}$/.test(port))
    return null;
  const n = Number(port);
  return n >= 1 && n <= 65535 ? { host, port: n } : null;
}
function redisListening(host, endpoint, port) {
  const inodes = [];
  for (const [file, loopback] of Object.entries(LOOPBACK_ONLY_ADDRESSES)) {
    const table = host.readFile(file);
    if (table === null)
      return null;
    for (const line of table.split(`
`).slice(1)) {
      const f = line.trim().split(/\s+/);
      const local = f[1]?.match(/^([0-9A-Fa-f]+):([0-9A-Fa-f]{4})$/);
      if (!local || f[3] !== "0A" || parseInt(local[2], 16) !== port)
        continue;
      if (!loopback.has(procNetAddress(local[1])))
        return null;
      inodes.push(f[9]);
    }
  }
  if (!inodes.length || inodes.some((i) => !/^[1-9]\d*$/.test(i)))
    return null;
  const holders = socketHolders(host, new Set(inodes));
  if (!holders)
    return null;
  const pids = new Set;
  const dirs = new Set;
  for (const inode of inodes) {
    const held = holders.get(inode);
    if (!held?.length)
      return null;
    for (const pid of held) {
      const cwd = host.readLink(`/proc/${pid}/cwd`);
      if (!SYSTEM_REDIS_EXES.has(host.readLink(`/proc/${pid}/exe`) ?? ""))
        return null;
      if (!cwd?.startsWith("/tmp/") || pathNormalize(cwd) !== cwd)
        return null;
      pids.add(pid);
      dirs.add(cwd);
    }
  }
  return `${endpoint} (redis pid ${[...pids].join(", ")}, data ${[...dirs].join(", ")})`;
}
function localRedisTargetOf(cmd, commands, command, host = LIVE_LOCAL_PG_HOST) {
  if (cmd.name !== "redis-cli" || host.platform !== "linux")
    return null;
  if ((cmd.env ?? []).length || cmd.chdir !== undefined || !cmd.raw.startsWith("redis-cli "))
    return null;
  const plain = (c) => LOCAL_PG_LINE_COMMANDS.has(c.name) && (c.raw === c.name || c.raw.startsWith(`${c.name} `));
  if (!commands.every((c) => c === cmd || plain(c)) || LINE_EXPANSION_RE.test(command))
    return null;
  if (!isPlainLine(command) || mayWriteFiles(command))
    return null;
  const written = writtenArgs(cmd);
  if (!written || !written.every(isLiteralShellWord) || cmd.args.some((a) => a.includes("\\")))
    return null;
  const target = redisFlushTarget(cmd.args);
  return target ? redisListening(host, `${target.host}:${target.port}`, target.port) : null;
}
var LOCAL_PG_URI_RE = /^postgres(?:ql)?:\/\/(?:([A-Za-z0-9_.-]+)(:[^@/?#\s'"]*)?@)?(localhost|127\.0\.0\.1|\[::1\]):(\d{1,5})\/([A-Za-z0-9_.-]+)$/;
var LOCAL_PG_HOST_LOCALHOST_RE = /(^|\s)(-h\s*|--host[=\s]\s*)(['"]?)localhost\3(?=\s|;|&|\||$)/g;
function localPgRewriteOf(cmd, command, host = LIVE_LOCAL_PG_HOST) {
  if (cmd.name !== "psql")
    return null;
  const addX = !cmd.args.some((a) => a === "--no-psqlrc" || /^-[A-Za-z]*X/.test(a));
  const candidates = [];
  const uris = cmd.args.map((a) => a.replace(/^(?:--dbname=|-d)(?=postgres)/, "")).filter((a) => /^postgres(?:ql)?:\/\//.test(a));
  if (uris.length === 1) {
    const m = LOCAL_PG_URI_RE.exec(uris[0]);
    if (!m)
      return null;
    const [, user, password, uriHost, port, db] = m;
    const at = command.indexOf(uris[0]);
    const quote = command[at - 1];
    const quoted = (quote === "'" || quote === '"') && command[at + uris[0].length] === quote;
    const start = quoted ? at - 1 : at;
    const end = at + uris[0].length + (quoted ? 1 : 0);
    const addrs = uriHost === "localhost" ? ["127.0.0.1", "::1"] : [uriHost.replace(/^\[|\]$/g, "")];
    for (const addr of addrs) {
      const flags = `${db}${addX ? " -X" : ""} -h ${addr} -p ${port}${user ? ` -U ${user}` : ""}`;
      const pgpass = password === undefined ? undefined : `${addr}:${port}:${db}:${user ?? "*"}:<password>`;
      candidates.push({ line: command.slice(0, start) + flags + command.slice(end), via: "a connection string", pgpass });
    }
  } else if (uris.length === 0) {
    const hits = [...command.matchAll(LOCAL_PG_HOST_LOCALHOST_RE)];
    if (hits.length !== 1)
      return null;
    for (const addr of ["127.0.0.1", "::1"]) {
      const line = command.replace(LOCAL_PG_HOST_LOCALHOST_RE, (_m, lead, flag) => `${lead}${flag}${addr}${addX ? " -X" : ""}`);
      candidates.push({ line, via: "`localhost`" });
    }
  } else
    return null;
  for (const candidate of candidates) {
    const rewritten = extractCommands(candidate.line);
    const psqls = rewritten.filter((c) => c.name === "psql");
    if (psqls.length !== 1)
      continue;
    const endpoint = localPgTargetOf(psqls[0], rewritten, candidate.line, host);
    if (endpoint !== null)
      return { ...candidate, endpoint };
  }
  return null;
}
var SCRATCH_PG = "/app/skills/scratch-postgres/scratch-pg";
var LOCAL_PG_HOST_RE = /^(?:localhost|127(?:\.\d{1,3}){3}|::1|\[::1\]|0\.0\.0\.0)$/i;
var PG_URI_HOSTS_RE = /^postgres(?:ql)?:\/\/(?:[^@/?#]*@)?([^/?#]*)/;
var PG_CONNINFO_HOST_RE = /(?:^|\s)host(?:addr)?\s*=\s*'?([^\s']+)/g;
var PG_PLAIN_DB_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
function isRemotePgHost(host) {
  return host !== "" && !host.startsWith("/") && !LOCAL_PG_HOST_RE.test(host);
}
function unresolvedPgTargetFix(cmd) {
  if (cmd.name !== "psql" && cmd.name !== "dropdb")
    return null;
  const written = writtenArgs(cmd);
  const literal = (i) => written === null || isLiteralShellWord(written[i]);
  for (const assignment of cmd.env ?? []) {
    const m = assignment.match(/^PGHOST(?:ADDR)?=(.*)$/);
    if (m && !/[$`]/.test(m[1]) && m[1].split(",").some(isRemotePgHost))
      return null;
  }
  let explicitDb;
  let positionalDb;
  const sql = [];
  const otherValue = cmd.name === "psql" ? new RegExp(`^(?:-[${PSQL_SHORT_FLAGS}]*[UpvfoLPTFR]|--(?:username|port|set|variable|file|output|log-file|pset|table-attr|field-separator|record-separator)=?)(.*)$`) : new RegExp(`^(?:-[${DROPDB_SHORT_FLAGS}]*[pU]|--(?:username|port)=?)(.*)$`);
  const kept = [];
  const spelledAt = (at) => written?.[at] ?? `'${cmd.args[at].replace(/'/g, `'\\''`)}'`;
  for (let i = 0;i < cmd.args.length; i++) {
    const a = cmd.args[i];
    if (cmd.name === "psql" && (new RegExp(`^-[${PSQL_SHORT_FLAGS}]+$`).test(a) || SCRATCH_PG_LONG_FLAGS.has(a))) {
      kept.push(spelledAt(i));
      continue;
    }
    const value = (option) => {
      const m = a.match(option);
      if (!m)
        return null;
      if (m[1])
        return { text: m[1], at: i };
      return i + 1 < cmd.args.length ? { text: cmd.args[i + 1], at: i + 1 } : null;
    };
    const host = value(new RegExp(`^(?:-[${cmd.name === "psql" ? PSQL_SHORT_FLAGS : DROPDB_SHORT_FLAGS}]*h|--host=?)(.*)$`));
    if (host) {
      if (literal(host.at) && host.text.split(",").some(isRemotePgHost))
        return null;
      i = host.at;
      continue;
    }
    const command = cmd.name === "psql" ? value(new RegExp(`^(?:-[${PSQL_SHORT_FLAGS}]*c|--command=?)(.*)$`)) : null;
    if (command) {
      const spelled = written && (command.at === i + 1 ? written[command.at] : written[i].replace(new RegExp(`^(?:-[${PSQL_SHORT_FLAGS}]*c|--command=)`), ""));
      sql.push(spelled || `'${command.text.replace(/'/g, `'\\''`)}'`);
      i = command.at;
      continue;
    }
    const other = value(otherValue);
    if (other) {
      if (cmd.name === "psql" && /^(?:-v|--set|--variable)/.test(a))
        kept.push(...other.at === i ? [spelledAt(i)] : [spelledAt(i), spelledAt(other.at)]);
      i = other.at;
      continue;
    }
    const maintenance = cmd.name === "dropdb" ? value(/^--maintenance-db=?(.*)$/) : null;
    const explicit = maintenance ?? value(/^(?:-d|--dbname=?)(.*)$/);
    const named = explicit ?? (a.startsWith("-") ? null : { text: a, at: i });
    if (!named)
      continue;
    const text = named.text;
    const word = named.at === i && text !== a ? text : written?.[named.at] ?? text;
    const shown = word.replace(/^(['"])([^]*)\1$/, "$2");
    const uriHosts = shown.match(PG_URI_HOSTS_RE)?.[1].split(",").map((h) => h.replace(/^\[([^\]]*)\].*$|:\d*$/, "$1")) ?? [];
    const atHosts = shown.startsWith("postgres") ? [...shown.matchAll(/@(\[[^\]]*\]|[^:/?#,@]+)/g)].map((m) => m[1].replace(/^\[|\]$/g, "")) : [];
    const queryHosts = shown.startsWith("postgres") ? [...shown.matchAll(/[?&](?:host|hostaddr)=([^&#]*)/gi)].flatMap((m) => m[1].split(",")) : [];
    const shownHosts = [...uriHosts, ...atHosts, ...queryHosts, ...[...shown.matchAll(PG_CONNINFO_HOST_RE)].flatMap((m) => m[1].split(","))];
    if (shownHosts.some((h) => !/[$`\\]/.test(h) && isRemotePgHost(h)))
      return null;
    const db = PG_PLAIN_DB_RE.test(text) ? text : (written?.[named.at] ?? text).match(/\/([A-Za-z_][A-Za-z0-9_]*)['"]?$/)?.[1];
    if (explicit && !maintenance)
      explicitDb = db ?? explicitDb;
    else if (!explicit)
      positionalDb ??= db;
    if (named.at > i)
      i = named.at;
  }
  const target = explicitDb ?? positionalDb ?? "<db>";
  const line = cmd.name === "dropdb" ? `${SCRATCH_PG} dropdb ${target}` : [`${SCRATCH_PG} psql ${target}`, ...kept, sql.length ? sql.map((s) => `-c ${s}`).join(" ") : "-c '<sql>'"].join(" ");
  return [
    `this ${cmd.name} reaches a database the guard can't name, through a variable, libpq's defaults or a local address it couldn't prove is a scratch Postgres, so it is refused instead of sent for approval.`,
    `If it is a scratch Postgres in this container, run it through the scratch-postgres helper, which needs no approval (it starts one under /tmp first if none is running: ${SCRATCH_PG} start):`,
    line,
    `If a test harness started its own Postgres, start that cluster with ${SCRATCH_PG} start --port <port> --role <the harness's user> instead and point the harness at it; its drops then need no approval.`,
    `If it is a real database, write its host out in the command and keep the password out of it: -h <host> -p <port> -U <user> -d <db>, with the password in ~/.pgpass or PGPASSWORD="$VAR", or a postgres:// URL whose host is written out and whose password stays in a variable. That goes to a person for approval.`
  ].join(`
`);
}
var GIT_HOOK_BYPASS_REASON = "Skipping or disabling git hooks is not allowed: a hook is the repo's own gate. Fix what it reports, then commit or push normally.";
var GIT_NO_VERIFY_LONG_RE = /^--no-veri(?:f|fy)?$/;
var GIT_NO_VERIFY_SUBCOMMANDS = new Set(["commit", "push", "merge", "am", "rebase", "cherry-pick", "revert", "pull"]);
var GIT_HOOK_CONFIG_KEY_RE = /^(?:core\.hookspath|bootstrap\.boundarychecker)$/i;
var GIT_HOOK_CONFIG_SECTION_RE = /^(?:core|bootstrap)$/i;
var GIT_COMMIT_VALUE_SHORT = new Set(["m", "F", "C", "c", "t", "u", "S"]);
var GIT_COMMIT_VALUE_LONG = new Set([
  "--message",
  "--file",
  "--author",
  "--date",
  "--reuse-message",
  "--reedit-message",
  "--template",
  "--fixup",
  "--squash",
  "--cleanup",
  "--trailer",
  "--pathspec-from-file"
]);
var GIT_CONFIG_MODES = {
  "replace-all": "write",
  add: "write",
  unset: "unset",
  "unset-all": "unset",
  "remove-section": "remove",
  "rename-section": "rename",
  get: "read",
  "get-all": "read",
  "get-regexp": "read",
  "get-urlmatch": "read",
  list: "read",
  "get-color": "read",
  "get-colorbool": "read"
};
function envDisablesHooks(env) {
  return env.some((entry) => /^HUSKY=0$/.test(entry) || /^HUSKY_SKIP_HOOKS=/.test(entry)) || envSetsGitConfig(env, GIT_HOOK_CONFIG_KEY_RE);
}
function envSetsGitConfig(env, key) {
  return env.some((entry) => {
    const m = /^GIT_CONFIG_(KEY_\d+|PARAMETERS)=([\s\S]*)$/i.exec(entry);
    if (!m)
      return false;
    if (m[1].toUpperCase() !== "PARAMETERS")
      return key.test(m[2]);
    return m[2].split(/['"\s=]+/).some((word) => key.test(word));
  });
}
var EXPORTERS = new Set(["export", "declare", "typeset"]);
function exportsRiskyConfig(cmd) {
  return cmd.args.some((arg) => {
    const m = /^(GIT_CONFIG_(?:KEY_\d+|PARAMETERS))(?:=([\s\S]*))?$/.exec(arg);
    if (!m)
      return false;
    const value = m[2] ?? provableWord(`$${m[1]}`, cmd, cmd.pos ?? -1);
    return value === null || /[$`]/.test(value) || envSetsGitConfig([`${m[1]}=${value}`], GIT_RISKY_CONFIG_KEY_RE);
  });
}
function gitOptionsSetConfig(args, sets) {
  for (let i = 0;i < gitSubcommandIndex(args); i++) {
    const arg = args[i];
    if ((arg === "-c" || arg === "--config-env") && sets(args[i + 1] ?? "", arg !== "-c"))
      return true;
    if (arg.startsWith("-c") && arg.length > 2 && sets(arg.slice(2), false))
      return true;
    if (arg.startsWith("--config-env=") && sets(arg.slice("--config-env=".length), true))
      return true;
  }
  return false;
}
var configKeyIs = (key) => (assignment) => (COMMAND_SUBSTITUTION_RE.test(assignment) ? substitutionWords(assignment) : [assignment]).some((a) => key.test(a.split("=")[0] ?? ""));
var COMMAND_SUBSTITUTION_RE = /\$\(|`/;
var substitutionWords = (value) => value.replace(/['"\\]/g, "").split(/[\s$()`;|&<>]+/).filter(Boolean);
function gitCommitSkipsHooks(args) {
  for (let i = 0;i < args.length; i++) {
    const arg = args[i];
    if (arg === "--")
      return false;
    if (GIT_NO_VERIFY_LONG_RE.test(arg))
      return true;
    if (arg.startsWith("--")) {
      if (GIT_COMMIT_VALUE_LONG.has(arg))
        i += 1;
      continue;
    }
    if (arg.startsWith("-") && arg.length > 1) {
      const letters = arg.slice(1);
      for (let j = 0;j < letters.length; j++) {
        const letter = letters[j];
        if (letter === "n")
          return true;
        if (GIT_COMMIT_VALUE_SHORT.has(letter)) {
          if (j === letters.length - 1 && letter !== "u" && letter !== "S")
            i += 1;
          break;
        }
      }
    }
  }
  return false;
}
function gitConfigWrites(args, key, section, removals = true) {
  const { subcommand, options, optionNames, operands } = parseGitConfig(args);
  let mode = null;
  for (const [name] of options) {
    if (name === "edit")
      return true;
    if (Object.prototype.hasOwnProperty.call(GIT_CONFIG_MODES, name))
      mode = GIT_CONFIG_MODES[name];
    else if (name.startsWith("no-") && Object.prototype.hasOwnProperty.call(GIT_CONFIG_MODES, name.slice(3)))
      mode = null;
  }
  const substituted = options.flatMap(([, value]) => value !== undefined && COMMAND_SUBSTITUTION_RE.test(value) ? [substitutionWords(value)] : []);
  const shifted = substituted.length > 0 || gitConfigOptionUnknown({ optionNames, operands });
  const optionUnknown = substituted.length > 0 || optionNames.some(unresolvedWord);
  const candidates = [...operands, ...substituted.flat()];
  const matches = (s) => section.test(s ?? "");
  const isKey = () => shifted ? candidates.some((p) => key.test(p)) : key.test(operands[0] ?? "");
  const renames = () => shifted ? candidates.some(matches) : matches(operands[1]) || removals && matches(operands[0]);
  const removes = () => removals && (shifted ? candidates.some(matches) : matches(operands[0]));
  switch (subcommand) {
    case "edit":
      return true;
    case "rename-section":
      return renames();
    case "remove-section":
      return removes();
    case "unset":
      return removals && isKey();
    case "set":
      return (operands.length > 1 || optionUnknown) && isKey();
    case "get":
    case "list":
      return false;
  }
  if (mode === "rename")
    return renames();
  if (mode === "remove")
    return removes();
  if (!isKey())
    return false;
  if (mode === "unset")
    return removals;
  if (operands.length < 2 && !optionUnknown)
    return false;
  return mode !== "read";
}
var unresolvedWord = (word) => /[$`*?[{]/.test(word) || word.startsWith("~");
function gitConfigOptionUnknown({ optionNames, operands }) {
  const firstLiteral = operands.findIndex((o) => !unresolvedWord(o));
  return optionNames.some(unresolvedWord) || operands.slice(0, firstLiteral < 0 ? undefined : firstLiteral).some(unresolvedWord);
}
function gitHookBypassReason(cmd) {
  if (cmd.name === "export" && envDisablesHooks(cmd.args))
    return GIT_HOOK_BYPASS_REASON;
  if (cmd.name !== "git")
    return null;
  if (envDisablesHooks(cmd.env ?? []))
    return GIT_HOOK_BYPASS_REASON;
  if (gitOptionsSetConfig(cmd.args, configKeyIs(GIT_HOOK_CONFIG_KEY_RE)))
    return GIT_HOOK_BYPASS_REASON;
  const sub = gitSubcommandIndex(cmd.args);
  const subcommand = cmd.args[sub];
  const rest = cmd.args.slice(sub + 1);
  if (subcommand === "commit")
    return gitCommitSkipsHooks(rest) ? GIT_HOOK_BYPASS_REASON : null;
  if (subcommand && GIT_NO_VERIFY_SUBCOMMANDS.has(subcommand) && rest.some((a) => GIT_NO_VERIFY_LONG_RE.test(a))) {
    return GIT_HOOK_BYPASS_REASON;
  }
  if (subcommand === "config" && gitConfigWrites(rest, GIT_HOOK_CONFIG_KEY_RE, GIT_HOOK_CONFIG_SECTION_RE)) {
    return GIT_HOOK_BYPASS_REASON;
  }
  if (subcommand === "clone" && gitCloneConfig(rest).some(configKeyIs(GIT_HOOK_CONFIG_KEY_RE)))
    return GIT_HOOK_BYPASS_REASON;
  return null;
}
function checkHardBlock(cmd) {
  for (const { via, inner } of execRuns(cmd)) {
    const reason = innerHardBlock(inner);
    if (reason === RUNS_RM)
      return `${via === "xargs" ? "xargs" : "find -exec"} rm is not allowed. Use trash for file deletion.`;
    if (reason)
      return `${via} runs a blocked command. ${reason}`;
  }
  const client = clientProgramBlock(cmd);
  if (client)
    return client;
  const onecliTokens = onecliTokenReason(cmd);
  if (onecliTokens)
    return onecliTokens;
  if (cmd.name === "find" && cmd.args.includes("-delete")) {
    return "find -delete permanently deletes files. Use trash instead.";
  }
  if (SHELLS.has(cmd.name)) {
    if (shellScript(cmd.name, cmd.args) || cmd.hasInputRedirect) {
      return "Shell inline execution (shell -c, here-strings) is not allowed. Run commands directly.";
    }
  }
  const hookBypass = gitHookBypassReason(cmd);
  if (hookBypass)
    return hookBypass;
  const applyPatch = applyPatchProtectionReason(cmd);
  if (applyPatch)
    return applyPatch;
  const shellWrite = shellWriteProtectionReason(cmd);
  if (shellWrite)
    return shellWrite;
  const gateSetting = gateSettingReason(cmd);
  if (gateSetting)
    return gateSetting;
  if (cmd.name === "eval")
    return "eval is not allowed. Run commands directly.";
  if (cmd.name === "unlink")
    return "unlink permanently deletes files. Use: trash <path>";
  if (cmd.name === "shred")
    return "shred permanently destroys file content. Use: trash <path>";
  if (cmd.name === "truncate")
    return "truncate destroys file content.";
  return null;
}
var APPLY_PATCH_COMMANDS = new Set(["apply_patch", "applypatch"]);
var COMMAND_LOOKUP = /(?:^|[\s;&|(])command\s+(?:-[a-zA-Z]+\s+)*-[a-zA-Z]*[vV]\b/;
function movedDir(dir, target) {
  if (target !== undefined)
    target = expandHome(target);
  if (target === undefined || !dir && !target.startsWith("/"))
    return;
  return target.startsWith("/") ? target : `${dir}/${target}`;
}
function directoryTracker(script, start) {
  const cds = (script?.cds ?? []).filter((step) => step.pos >= 0);
  const scopes = [];
  let dir = start;
  let next = 0;
  const leave = (at) => {
    while (scopes.length && scopes[scopes.length - 1].end <= at)
      dir = scopes.pop().dir;
  };
  return (pos) => {
    for (;next < cds.length && cds[next].pos < pos; next++) {
      const step = cds[next];
      leave(step.pos);
      if (step.scopeEnd !== undefined && scopes[scopes.length - 1]?.end !== step.scopeEnd)
        scopes.push({ end: step.scopeEnd, dir });
      dir = movedDir(dir, step.target);
    }
    leave(pos);
    return dir;
  };
}
function directoriesAt(script, start, pos, at = directoryTracker(script, start)) {
  if (pos !== undefined)
    return [at(pos)];
  const nested = (script?.cds ?? []).filter((step) => step.pos < 0 && step.target !== undefined);
  return [start, ...nested.map((step) => movedDir(start, step.target))];
}
function commandDirs(cmd) {
  return directoriesAt(cmd.script, cmd.chdir ?? cmd.script?.cwd, cmd.pos);
}
function protectedIn(paths, dirs) {
  for (const dir of dirs) {
    const path = firstProtectedPath(paths, dir);
    if (path)
      return editRefusal(path, dir);
  }
  return null;
}
function applyPatchProtectionReason(cmd) {
  if (!APPLY_PATCH_COMMANDS.has(cmd.name))
    return null;
  if (COMMAND_LOOKUP.test(cmd.raw))
    return null;
  if (process.env.SKIP_FILE_PROTECTION === "1")
    return null;
  const unreadable = `${cmd.name} with a patch the file-protection guard cannot read is not allowed. Use the apply_patch tool, or give the patch as its only input in a quoted heredoc (<<'EOF').`;
  const piped = cmd.pipedInput !== undefined || cmd.pos !== undefined && (cmd.script?.pipedInto.has(cmd.pos) ?? false);
  const stdinTexts = cmd.stdinTexts ?? [];
  if ((cmd.stdinFiles?.length ?? 0) > 0 || piped)
    return unreadable;
  let patch;
  let expanded;
  if (cmd.args.length === 1 && stdinTexts.length === 0) {
    [patch] = cmd.args;
    const words = argumentWords(cmd);
    expanded = /[$`]/.test(patch) && !(words.length === 1 && /^'[^']*'$/.test(words[0].word));
  } else if (cmd.args.length === 0 && stdinTexts.length === 1) {
    [patch] = stdinTexts;
    expanded = (cmd.stdinExpanded?.length ?? 0) > 0;
  } else {
    return unreadable;
  }
  const paths = filePathsFromPatch(patch);
  if (paths.length === 0 || expanded && (cmd.args.length === 1 || paths.some((p) => /[$`\\]/.test(p))))
    return unreadable;
  return protectedIn(paths, commandDirs(cmd));
}
var UNREADABLE_WRITES = "file-protection \u2014 the guard can't read which files this command line writes, so it is refused. Run it as simpler separate commands.";
var SU_OPTIONS = {
  short: {
    m: "preserve-environment",
    p: "preserve-environment",
    w: "whitelist-environment",
    g: "group",
    G: "supp-group",
    l: "login",
    c: "command",
    f: "fast",
    s: "shell",
    P: "pty",
    h: "help",
    V: "version"
  },
  long: {
    ...valued("whitelist-environment", "group", "supp-group", "command", "session-command", "shell"),
    ...flags("preserve-environment", "login", "fast", "pty", "help", "version")
  }
};
var WATCH_OPTIONS = {
  short: {
    b: "beep",
    c: "color",
    C: "no-color",
    d: "differences",
    e: "errexit",
    g: "chgexit",
    q: "equexit",
    n: "interval",
    p: "precise",
    r: "no-rerun",
    t: "no-title",
    w: "no-wrap",
    x: "exec",
    h: "help",
    v: "version"
  },
  long: {
    ...valued("equexit", "interval"),
    ...attached("differences"),
    ...flags("beep", "color", "no-color", "errexit", "chgexit", "precise", "no-rerun", "no-title", "no-wrap", "exec", "help", "version")
  }
};
var SED_OPTIONS = {
  short: { n: "quiet", e: "expression", f: "file", i: "in-place", l: "line-length", E: "regexp-extended", r: "regexp-extended", s: "separate", u: "unbuffered", z: "null-data" },
  long: {
    ...valued("expression", "file", "line-length"),
    ...attached("in-place"),
    ...flags("quiet", "silent", "debug", "follow-symlinks", "posix", "regexp-extended", "separate", "sandbox", "unbuffered", "null-data", "help", "version")
  }
};
var CP_OPTIONS = {
  short: {
    a: "archive",
    f: "force",
    i: "interactive",
    l: "link",
    L: "dereference",
    n: "no-clobber",
    P: "no-dereference",
    R: "recursive",
    r: "recursive",
    s: "symbolic-link",
    S: "suffix",
    t: "target-directory",
    T: "no-target-directory",
    v: "verbose",
    x: "one-file-system"
  },
  long: {
    ...valued("no-preserve", "sparse", "suffix", "target-directory"),
    ...attached("backup", "preserve", "reflink", "update", "context"),
    ...flags("archive", "attributes-only", "copy-contents", "debug", "force", "interactive", "link", "dereference", "no-clobber", "no-dereference", "parents", "recursive", "remove-destination", "strip-trailing-slashes", "symbolic-link", "no-target-directory", "verbose", "one-file-system", "help", "version")
  }
};
var MV_OPTIONS = {
  short: { f: "force", i: "interactive", n: "no-clobber", S: "suffix", t: "target-directory", T: "no-target-directory", v: "verbose", Z: "context" },
  long: {
    ...valued("suffix", "target-directory"),
    ...attached("backup", "update"),
    ...flags("debug", "force", "interactive", "no-clobber", "no-copy", "strip-trailing-slashes", "no-target-directory", "verbose", "context", "help", "version")
  }
};
function sedInPlaceFiles(args) {
  const { options, operands } = parseOptions(args, SED_OPTIONS);
  if (!options.some(([o]) => o === "in-place"))
    return [];
  const scriptGiven = options.some(([o]) => o === "expression" || o === "file");
  const rest = !scriptGiven && operands[0] === "" ? operands.slice(1) : operands;
  return scriptGiven ? rest : rest.slice(1);
}
function mayBeDirectory(path, dir) {
  if (path.endsWith("/") || path === "." || path === "..")
    return true;
  if (!path.startsWith("/") && dir === undefined)
    return true;
  try {
    return statSync3(pathResolve2(dir ?? "/", path)).isDirectory();
  } catch {
    return false;
  }
}
function copyMoveWrites(cmd, dir) {
  const { options, operands } = parseOptions(cmd.args, cmd.name === "mv" ? MV_OPTIONS : CP_OPTIONS);
  const target = options.find(([o]) => o === "target-directory")?.[1];
  const sources = target === undefined ? operands.slice(0, -1) : operands;
  const dest = target ?? operands[operands.length - 1];
  if (dest === undefined || !sources.length)
    return { dest: [], into: [], sources: [] };
  const intoDir = target !== undefined || sources.length > 1 || !options.some(([o]) => o === "no-target-directory") && mayBeDirectory(dest, dir);
  return { dest: [dest], into: intoDir ? sources.map((s) => join4(dest, basename2(s))) : [], sources };
}
var OPERAND_WRITERS = new Set([
  "tee",
  "sponge",
  "dd",
  "sed",
  "cp",
  "mv",
  "ln",
  "install",
  "rsync",
  "rm",
  "rmdir",
  "trash",
  "trash-put",
  "unlink",
  "shred",
  "truncate",
  "chmod",
  "chown",
  "chgrp",
  "git",
  "find",
  "tar",
  "unzip",
  "patch",
  "perl",
  "awk",
  "gawk",
  "less"
]);
var REMOVERS = new Set(["rm", "rmdir", "trash", "trash-put", "unlink", "shred"]);
var GIT_TREE_WRITERS = new Set([
  "checkout",
  "switch",
  "restore",
  "rm",
  "clean",
  "stash",
  "reset",
  "apply",
  "am",
  "merge",
  "pull",
  "rebase",
  "cherry-pick",
  "revert",
  "mv",
  "checkout-index",
  "read-tree"
]);
var UPDATE_QUIET = /^(?:-q|--quiet|-v|--verbose|--stat|-n|--no-stat|--no-edit|--ff-only)$/;
function landsUpstream(cmd, at, sub, rest) {
  if (cmd.args.slice(0, at).some((a) => a === "-c" || /^--(?:config-env|git-dir|work-tree)\b/.test(a)) || (cmd.env ?? []).some((e) => /^(?:GIT_|HOME=|XDG_CONFIG_HOME=)/.test(e)) || /(?:^|[\s;&|("'])(?:GIT_\w*|HOME|XDG_CONFIG_HOME)["']?=/.test(cmd.script?.command ?? cmd.raw))
    return false;
  const named = rest.filter((a) => !a.startsWith("-"));
  if (rest.some((a) => a.startsWith("-") && !UPDATE_QUIET.test(a)))
    return false;
  if (sub === "pull")
    return named.length === 0;
  return rest.includes("--ff-only") && named.length === 1 && /^(?:origin\/main|@\{u(?:pstream)?\})$/.test(named[0]);
}
var UPDATE_REFUSAL = "file-protection \u2014 the live guard takes only the upstream that was reviewed. Run plain `git pull --ff-only` in it, with no remote or branch, no -c, --git-dir or --work-tree option, and no GIT_* or HOME setting on the line; for anything else, edit a worktree and open a PR.";
var FIND_ACTIONS = /^-(?:delete|exec|execdir|ok|okdir|fprint0?|fprintf|fls)$/;
function optionValues(args, short, long) {
  const out = [];
  for (let i = 0;i < args.length; i++) {
    const a = args[i];
    if (a === "--")
      break;
    if (long && a === `--${long}` && args[i + 1] !== undefined)
      out.push(args[++i]);
    else if (long && a.startsWith(`--${long}=`))
      out.push(a.slice(long.length + 3));
    else if (short && a === `-${short}` && args[i + 1] !== undefined)
      out.push(args[++i]);
    else if (short && a.startsWith(`-${short}`) && !a.startsWith("--") && a.length > 2)
      out.push(a.slice(2));
  }
  return out;
}
function gitTree(cmd) {
  let tree = ".";
  const set = (dir) => {
    tree = dir.startsWith("/") || tree === "." ? dir : join4(tree, dir);
  };
  for (const e of cmd.env ?? [])
    if (e.startsWith("GIT_WORK_TREE="))
      set(e.slice("GIT_WORK_TREE=".length));
  let i = 0;
  for (;i < cmd.args.length && cmd.args[i].startsWith("-"); i += GIT_GLOBAL_VALUE_OPTS.has(cmd.args[i]) ? 2 : 1) {
    const a = cmd.args[i];
    if (a === "-C" && cmd.args[i + 1] !== undefined)
      set(cmd.args[i + 1]);
    else if (a.startsWith("--work-tree="))
      set(a.slice("--work-tree=".length));
    else if (a === "--work-tree" && cmd.args[i + 1] !== undefined) {
      set(cmd.args[i + 1]);
      i++;
    } else if (a === "-c" && /^core\.worktree=/i.test(cmd.args[i + 1] ?? ""))
      set(cmd.args[i + 1].slice("core.worktree=".length));
  }
  return { tree, at: i };
}
function gitWrites(cmd) {
  const { tree, at } = gitTree(cmd);
  const sub = cmd.args[at];
  const rest = cmd.args.slice(at + 1);
  const output = [...optionValues(rest, null, "output"), ...sub === "format-patch" ? optionValues(rest, "o", "output-directory") : []];
  const out = output.map((path) => ({ path: path.startsWith("/") ? path : join4(tree, path) }));
  if (!GIT_TREE_WRITERS.has(sub))
    return out;
  if (sub === "stash" && /^(?:list|show)$/.test(rest[0] ?? ""))
    return out;
  if (sub === "reset" && !rest.some((a) => /^--(?:hard|merge|keep)$/.test(a)))
    return out;
  if (sub === "clean" && rest.some((a) => a === "--dry-run" || /^-[a-z]*n/.test(a)))
    return out;
  if (sub === "apply" && rest.some((a) => /^--(?:check|stat|numstat|summary)$/.test(a)))
    return out;
  if (sub === "read-tree" && !rest.includes("-u"))
    return out;
  if ((sub === "pull" || sub === "merge") && landsUpstream(cmd, at, sub, rest))
    return out;
  const valued = /^(?:-e|--exclude|-s|--source|-b|-B|--orphan|-m|--message)$/;
  const named = sub === "checkout" ? rest.includes("--") ? rest.slice(rest.indexOf("--") + 1) : [] : ["clean", "restore", "rm"].includes(sub) ? operandsOf(rest.filter((_a, j) => !valued.test(rest[j - 1] ?? ""))) : [];
  const paths = named.length ? named.map((p) => p.startsWith("/") ? p : join4(tree, p)) : [tree];
  return [...out, ...paths.map((path) => ({ path, removes: sub === "clean" || sub === "rm" }))];
}
function inPlaceFiles(cmd) {
  const perl = cmd.name === "perl";
  if (perl ? !cmd.args.some((a) => /^-[a-zA-Z]*i/.test(a) && !a.startsWith("--")) : !optionValues(cmd.args, "i", "include").some((v) => /^inplace\b/.test(v)))
    return [];
  const valued = perl ? /^-[eEIMmx]$/ : /^-[fvFie]$|^--(?:file|assign|field-separator|include|source)$/;
  const program = perl ? /^-[a-zA-Z]*[eE]/ : /^-[fe]|^--(?:file|source)/;
  const operands = cmd.args.filter((a, j) => !a.startsWith("-") && !valued.test(cmd.args[j - 1] ?? ""));
  return cmd.args.some((a) => program.test(a)) ? operands : operands.slice(1);
}
function operandWrites(cmd, dir) {
  const writes = (paths, removes = false) => paths.filter(Boolean).map((path) => ({ path, removes }));
  const operands = operandsOf(cmd.args);
  if (cmd.name === "tee" || cmd.name === "sponge" || cmd.name === "truncate")
    return writes(operands);
  if (REMOVERS.has(cmd.name))
    return writes(operands, true);
  if (cmd.name === "chmod" || cmd.name === "chown" || cmd.name === "chgrp") {
    return writes(cmd.args.some((a) => a.startsWith("--reference")) ? operands : operands.slice(1));
  }
  if (cmd.name === "dd")
    return writes(cmd.args.filter((a) => a.startsWith("of=")).map((a) => a.slice(3)));
  if (cmd.name === "sed")
    return writes(sedInPlaceFiles(cmd.args));
  if (cmd.name === "perl" || cmd.name === "awk" || cmd.name === "gawk")
    return writes(inPlaceFiles(cmd));
  if (cmd.name === "less")
    return writes([...optionValues(cmd.args, "o", "log-file"), ...optionValues(cmd.args, "O", "LOG-FILE")]);
  if (cmd.name === "cp" || cmd.name === "install") {
    const { dest, into } = copyMoveWrites({ ...cmd, name: "cp" }, dir);
    const recursive = cmd.name === "cp" && cmd.args.some((a) => a === "--recursive" || a === "--archive" || /^-[a-zA-Z]*[rRa]/.test(a) && !a.startsWith("--"));
    const noTarget = cmd.args.some((a) => a === "--no-target-directory" || /^-[a-zA-Z]*T/.test(a) && !a.startsWith("--"));
    return [...dest.map((path) => ({ path, fills: recursive && noTarget })), ...into.map((path) => ({ path, fills: recursive }))];
  }
  if (cmd.name === "ln") {
    const target = optionValues(cmd.args, "t", "target-directory")[0];
    const sources = target === undefined && operands.length > 1 ? operands.slice(0, -1) : operands;
    const linked = cmd.args.some((a) => a === "--symbolic" || /^-[a-zA-Z]*s/.test(a)) ? "symbolic" : "hard";
    const { dest, into } = copyMoveWrites({ ...cmd, name: "cp" }, dir);
    return [...writes([...dest, ...into]), ...sources.map((path) => ({ path, linked }))];
  }
  if (cmd.name === "mv") {
    const { dest, into, sources } = copyMoveWrites(cmd, dir);
    return [...writes([...dest, ...into]), ...writes(sources, true)];
  }
  if (cmd.name === "rsync") {
    const local = operands.filter((o) => !/^[^/]*:/.test(o));
    const dest = operands[operands.length - 1];
    if (operands.length < 2 || !local.includes(dest))
      return [];
    const removes = cmd.args.some((a) => a.startsWith("--delete") || a === "--remove-source-files");
    const into = operands.slice(0, -1).map((s) => /\/\.?$/.test(s) ? dest : join4(dest, basename2(s)));
    return [...writes([dest], removes), ...into.map((path) => ({ path, fills: true, removes, reachOnly: true })), ...cmd.args.includes("--remove-source-files") ? writes(local.slice(0, -1), true) : []];
  }
  if (cmd.name === "find") {
    const files = cmd.args.filter((a, j) => /^-f(?:print0?|printf|ls)$/.test(cmd.args[j - 1] ?? ""));
    if (!cmd.args.includes("-delete"))
      return writes(files);
    const end = cmd.args.findIndex((a) => /^[-(!]/.test(a));
    const starts = cmd.args.slice(0, end < 0 ? cmd.args.length : end);
    return [...writes(files), ...writes(starts.length ? starts : ["."], true)];
  }
  if (cmd.name === "tar") {
    const first = cmd.args[0] ?? "";
    const extract = cmd.args.some((a) => a === "--extract" || a === "--get" || /^-[a-zA-Z]*x/.test(a) && !a.startsWith("--")) || /^[a-zA-Z]+$/.test(first) && first.includes("x");
    return extract ? [{ path: optionValues(cmd.args, "C", "directory").at(-1) ?? ".", fills: true }] : [];
  }
  if (cmd.name === "unzip") {
    if (cmd.args.some((a) => /^-[a-zA-Z]*[ltvZpcz]/.test(a)))
      return [];
    return [{ path: optionValues(cmd.args, "d", null).at(-1) ?? ".", fills: true }];
  }
  if (cmd.name === "patch") {
    if (cmd.args.some((a) => a === "--dry-run"))
      return [];
    const into = optionValues(cmd.args, "d", "directory").at(-1) ?? ".";
    const valued = /^-[pdioDBFgrVxYzF]$|^--(?:strip|directory|input|output|reject-file|prefix|suffix)$/;
    const named = cmd.args.filter((a, j) => !a.startsWith("-") && !valued.test(cmd.args[j - 1] ?? "")).slice(0, 1);
    return writes([into, ...optionValues(cmd.args, "o", "output"), ...named.map((p) => p.startsWith("/") ? p : join4(into, p))]);
  }
  if (cmd.name === "git")
    return gitWrites(cmd);
  return [];
}
var FILE_READERS = new Set([
  "cat",
  "head",
  "tail",
  "less",
  "more",
  "grep",
  "egrep",
  "fgrep",
  "rg",
  "jq",
  "stat",
  "ls",
  "wc",
  "diff",
  "sha256sum",
  "md5sum",
  "cmp",
  "echo",
  "printf",
  "[",
  "[[",
  "test",
  "readlink",
  "realpath",
  "basename",
  "dirname",
  "file"
]);
var GIT_READERS = new Set(["diff", "log", "show", "blame"]);
var gateSettingPaths = () => [
  deploymentFilePath(LAB_SCOPE_FILE, LAB_SCOPE_FILE_ENV),
  deploymentFilePath(DEV_SCOPE_FILE, DEV_SCOPE_FILE_ENV),
  deploymentFilePath(MERGE_SCOPE_FILE, MERGE_SCOPE_FILE_ENV),
  deploymentFilePath(SEND_SCOPE_FILE, SEND_SCOPE_FILE_ENV),
  deploymentFilePath(RESPONSE_SECRETS_FILE, RESPONSE_SECRETS_FILE_ENV)
].filter((p) => p !== null);
var OPEN_WORD = /[*?[]|\$|`/;
var SHELL_FILLED = /\$\{[^}]*\}|\$\w+|\$\([^)]*\)|`[^`]*`/g;
function segmentPattern(word) {
  const glob = word.replace(SHELL_FILLED, "*").replace(/['"\\]/g, "");
  const parts = glob.split(/(\[[^\]]*\]|\*|\?)/);
  return new RegExp(`^${parts.map((p) => p === "*" ? ".*" : p === "?" || /^\[.*\]$/.test(p) ? "." : p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("")}$`);
}
function segmentsReach(pattern, target, removes) {
  for (const [i, segment] of pattern.entries()) {
    if (i >= target.length)
      return true;
    if (!(OPEN_WORD.test(segment) ? segmentPattern(segment).test(target[i]) : segment === target[i]))
      return false;
  }
  return pattern.length === target.length || removes;
}
function mayReachGuarded(write, dir, locations) {
  const path = expandHome(write.path);
  if (dir === undefined && !path.startsWith("/"))
    return false;
  const full = path.startsWith("/") ? path : `${dir}/${path}`;
  if (!OPEN_WORD.test(full)) {
    const resolved = normalizeEditPath(full);
    const paths = [resolved, realTarget(resolved)];
    return locations.some((l) => paths.some((p) => (!!write.removes || !!write.fills) && (l.startsWith(`${p}/`) || !!write.fills && l === p)));
  }
  if (GUARD_ROOTS.unread)
    return true;
  const segments = (s) => s.split("/").filter(Boolean);
  const pattern = segments(normalizeEditPath(full.replace(SHELL_FILLED, "*")));
  if (locations.some((l) => segmentsReach(pattern, segments(l), !!write.removes || !!write.fills)))
    return true;
  const name = path.slice(path.lastIndexOf("/") + 1);
  return !/[$`]/.test(name) && OPEN_WORD.test(path.slice(0, path.lastIndexOf("/") + 1)) && GATE_SETTING_FILES.some((f) => segmentPattern(name).test(f));
}
function linkReachesGuarded(write, dirs, settings) {
  if (write.linked === "hard" && protectedIn([write.path], dirs))
    return true;
  return dirs.some((dir) => {
    const path = expandHome(write.path);
    if (dir === undefined && !path.startsWith("/"))
      return false;
    const full = normalizeEditPath(path, dir);
    if (!OPEN_WORD.test(full))
      return GATE_SETTING_FILES.includes(basename2(realTarget(full))) || GATE_SETTING_FILES.includes(basename2(full));
    return mayReachGuarded({ path: full }, dir, settings);
  });
}
function gateSettingReason(cmd) {
  if (process.env.SKIP_FILE_PROTECTION === "1" || FILE_READERS.has(cmd.name))
    return null;
  if (cmd.name === "find" && !cmd.args.some((a) => FIND_ACTIONS.test(a)))
    return null;
  if (cmd.name === "git") {
    let i = 0;
    while (i < cmd.args.length && cmd.args[i].startsWith("-"))
      i += GIT_GLOBAL_VALUE_OPTS.has(cmd.args[i]) ? 2 : 1;
    if (GIT_READERS.has(cmd.args[i]))
      return null;
  }
  const words = argumentWords(cmd);
  for (const [i, arg] of cmd.args.entries()) {
    const values = words[i] ? expandWords([words[i]], cmd) : null;
    for (const word of values?.length ? [...values, arg] : [arg]) {
      if (/\s/.test(word) || /^[A-Za-z_]\w*=/.test(word))
        continue;
      const named = GATE_SETTING_FILES.find((f) => word === f || word.endsWith(`/${f}`) || word.includes(`/${f}.`) || word.startsWith(`${f}.`));
      if (named)
        return `file-protection \u2014 '${word}' names ${named}, a gate's settings: a command may only read it (cat, grep, diff, git show \u2026). Its owner changes it.`;
    }
  }
  return null;
}
function shellWriteProtectionReason(cmd) {
  if (process.env.SKIP_FILE_PROTECTION === "1" || !OPERAND_WRITERS.has(cmd.name))
    return null;
  const dirs = commandDirs(cmd);
  const words = argumentWords(cmd);
  const args = cmd.args.map((a, i) => {
    const values = OPEN_WORD.test(a) && words[i] ? expandWords([words[i]], cmd) : null;
    return values?.length === 1 ? values[0] : a;
  });
  const all = operandWrites({ ...cmd, args }, dirs[0]);
  const links = all.filter((w) => w.linked);
  const writes = all.filter((w) => !w.linked);
  const refusal = protectedIn(writes.filter((w) => !w.reachOnly).map((w) => w.path), dirs);
  if (refusal)
    return cmd.name === "git" && /live guard or its source/.test(refusal) && /^(?:pull|merge)$/.test(cmd.args[gitTree(cmd).at] ?? "") ? UPDATE_REFUSAL : refusal;
  const open = writes.filter((w) => w.removes || w.fills || OPEN_WORD.test(w.path));
  const settings = open.length || links.length ? [...gateSettingPaths(), ...GUARD_ROOTS.roots.flatMap((root) => GATE_SETTING_FILES.map((f) => join4(root, f)))] : [];
  const locations = [...GUARD_ROOTS.roots, ...settings];
  const reached = open.find((w) => dirs.some((dir) => mayReachGuarded(w, dir, locations)));
  if (reached)
    return `file-protection \u2014 ${cmd.name} may change '${reached.path}', which may hold or reach the live guard or a gate's settings. Name a path written out, away from them.`;
  const link = links.find((w) => linkReachesGuarded(w, dirs, settings));
  return link ? `file-protection \u2014 ln links '${link.path}', a protected file or one that may be, so a later write through the link would change it. Its owner changes it.` : null;
}
var WRITING_REDIRECTS = new Set([">", ">>", ">|", "&>", "&>>", "<>", ">&"]);
function compoundNodes(node, out = []) {
  if (Array.isArray(node)) {
    for (const item of node)
      compoundNodes(item, out);
    return out;
  }
  if (!node || typeof node !== "object")
    return out;
  const value = node;
  if (value.type === "Command")
    return out;
  out.push(value);
  for (const key of ["commands", "command", "body", "clause", "then", "else"])
    compoundNodes(value[key], out);
  if (Array.isArray(value.items))
    for (const item of value.items)
      compoundNodes(item?.body, out);
  return out;
}
function lineRedirectWrites(command, parsed) {
  const ast = parsed ?? parseShell(command);
  const commands = walkCommandNodes(ast);
  const scripts = new Set([ast]);
  for (const node of commands) {
    const owner = SUBSTITUTION_OF.get(node);
    if (owner)
      scripts.add(owner);
  }
  const holders = [
    ...commands.map((node) => [node, SUBSTITUTION_OF.get(node)]),
    ...[...scripts].flatMap((s) => compoundNodes(s).map((node) => [node, s === ast ? undefined : s]))
  ];
  const writes = [];
  for (const [node, owner] of holders) {
    let redirects = Array.isArray(node.redirects) ? node.redirects : [];
    const nameless = node.type === "Command" && !node.name && !node.prefix?.length && !node.suffix?.length && !redirects.length;
    if (nameless && typeof node.pos === "number" && typeof node.end === "number") {
      const text = owner ? SUBSTITUTION_TEXT.get(owner) : command;
      const span = text?.slice(node.pos, node.end).trim();
      if (span) {
        try {
          redirects = walkCommandNodes(parseShell(`: ${span}`))[0]?.redirects ?? [];
        } catch {
          throw new Error("a redirect on a command with no name that cannot be read");
        }
      }
    }
    for (const r of redirects) {
      if (!WRITING_REDIRECTS.has(r?.operator) || !r.target)
        continue;
      if (r.target.parts?.length === 1 && r.target.parts[0]?.type === "ProcessSubstitution")
        continue;
      const target = wordValue(r.target);
      if (r.operator === ">&" && /^(?:\d+|-)$/.test(target))
        continue;
      const pos = owner === undefined && !nameless && typeof r.pos === "number" ? r.pos : owner === undefined ? node.pos : undefined;
      writes.push({ target, ...typeof pos === "number" ? { pos } : {} });
    }
  }
  return writes;
}
function redirectProtectionReason(command, commands, cwd) {
  if (process.env.SKIP_FILE_PROTECTION === "1")
    return null;
  let writes;
  try {
    writes = lineRedirectWrites(command, commands[0]?.script?.ast).filter((w) => w.target && !DISCARD_TARGETS.has(w.target));
  } catch {
    return shellParseProblem(command) ?? UNREADABLE_WRITES;
  }
  const script = commands[0]?.script;
  const at = directoryTracker(script, cwd);
  const ordered = [...writes.filter((w) => w.pos === undefined), ...writes.filter((w) => w.pos !== undefined).sort((a, b) => a.pos - b.pos)];
  let locations;
  for (const write of ordered) {
    const dirs = directoriesAt(script, cwd, write.pos, at);
    let target = write.target;
    if (script && write.pos !== undefined && /[$`]/.test(target)) {
      const read = evalWord(target, script.view ??= viewShell(script.command), write.pos);
      target = read.value;
    }
    const refusal = protectedIn([target], dirs);
    if (refusal)
      return refusal;
    if (!OPEN_WORD.test(target))
      continue;
    locations ??= [...GUARD_ROOTS.roots, ...gateSettingPaths()];
    if (dirs.some((dir) => mayReachGuarded({ path: target }, dir, locations))) {
      return `file-protection \u2014 a redirect may write '${target}', which may reach the live guard or a gate's settings. Name a path written out, away from them.`;
    }
  }
  return null;
}
var PGREP_VALUE_SHORT = new Set(["d", "g", "G", "P", "s", "t", "u", "U", "F", "r", "O", "q"]);
var PGREP_VALUE_LONG = new Set([
  "--delimiter",
  "--pgroup",
  "--group",
  "--parent",
  "--session",
  "--terminal",
  "--euid",
  "--uid",
  "--pidfile",
  "--signal",
  "--ns",
  "--nslist",
  "--cgroup",
  "--env",
  "--runstates",
  "--older",
  "--queue"
]);
var PKILL_SIGNAL_ARG = /^-(?:\d+|SIG[A-Z0-9+-]+|[A-Z][A-Z0-9+-]+)$/;
function parsePgrepArgs(args) {
  const parsed = { full: false, ignoreCase: false, ignoreAncestors: false, pattern: undefined };
  for (let i = 0;i < args.length; i++) {
    const a = args[i];
    if (a === "--") {
      parsed.pattern ??= args[i + 1];
      break;
    }
    if (a.startsWith("--")) {
      const name = a.split("=")[0];
      if (name === "--full")
        parsed.full = true;
      if (name === "--ignore-case")
        parsed.ignoreCase = true;
      if (name === "--ignore-ancestors")
        parsed.ignoreAncestors = true;
      if (PGREP_VALUE_LONG.has(name) && !a.includes("="))
        i += 1;
      continue;
    }
    if (a.startsWith("-") && a.length > 1) {
      if (PKILL_SIGNAL_ARG.test(a))
        continue;
      for (let j = 1;j < a.length; j++) {
        const flag = a[j];
        if (flag === "f")
          parsed.full = true;
        if (flag === "i")
          parsed.ignoreCase = true;
        if (flag === "A")
          parsed.ignoreAncestors = true;
        if (PGREP_VALUE_SHORT.has(flag)) {
          if (j === a.length - 1)
            i += 1;
          break;
        }
      }
      continue;
    }
    parsed.pattern ??= a;
  }
  return parsed;
}
function isSelfMatchingFullPattern(cmd, ownText) {
  const { full, ignoreCase, ignoreAncestors, pattern } = parsePgrepArgs(cmd.args);
  if (!full || ignoreAncestors || pattern === undefined)
    return false;
  try {
    return new RegExp(pattern, ignoreCase ? "i" : "").test(ownText);
  } catch {
    return true;
  }
}
var SELF_KILL_REASON = "matches the full command line of every process, including the shell running this command, so it can kill " + "its own caller. Write the pattern so its own text cannot match it, e.g. a bracket class: pkill -f '[s]erver.js', " + "or add -A (--ignore-ancestors) where procps-ng supports it.";
function substitutionCommands(arg) {
  const m = arg.match(/^\$\(([\s\S]*)\)$/) ?? arg.match(/^`([\s\S]*)`$/);
  return m ? extractCommands(m[1]) : [];
}
function selfMatchingKillReason(commands, ownText) {
  for (const cmd of commands) {
    if (cmd.name === "pkill" && isSelfMatchingFullPattern(cmd, ownText))
      return `pkill -f ${SELF_KILL_REASON}`;
  }
  const fedToKill = commands.filter((c) => c.name === "kill").flatMap((c) => c.args.flatMap(substitutionCommands));
  const pipedToKill = commands.some((c) => c.name === "xargs" && c.args.includes("kill")) || commands.some((c) => c.name === "kill") && /\|\s*while\s+(?:IFS=\S*\s+)?read\b/.test(ownText);
  if (pipedToKill)
    fedToKill.push(...commands);
  if (fedToKill.some((c) => c.name === "pgrep" && isSelfMatchingFullPattern(c, ownText))) {
    return `kill fed by pgrep -f ${SELF_KILL_REASON}`;
  }
  return null;
}
var IN_PROGRESS_MARKERS = [
  ["MERGE_HEAD", "merge"],
  ["CHERRY_PICK_HEAD", "cherry-pick"],
  ["REVERT_HEAD", "revert"],
  ["rebase-merge", "rebase"],
  ["rebase-apply", "rebase"]
];
function gitDirFor(start) {
  let dir = start;
  for (;; ) {
    const dotGit = join4(dir, ".git");
    try {
      const st = statSync3(dotGit);
      if (st.isDirectory())
        return dotGit;
      if (st.isFile()) {
        const m = readFileSync3(dotGit, "utf-8").match(/^gitdir:\s*(.+?)\s*$/m);
        if (m)
          return pathResolve2(dir, m[1]);
      }
    } catch {}
    const parent = dirname4(dir);
    if (parent === dir)
      return null;
    dir = parent;
  }
}
function operationInGitDir(gitDir) {
  for (const [marker, operation] of IN_PROGRESS_MARKERS) {
    if (existsSync2(join4(gitDir, marker)))
      return operation;
  }
  return null;
}
function inProgressGitOperation(dir) {
  const gitDir = gitDirFor(dir);
  return gitDir ? operationInGitDir(gitDir) : null;
}
function gitRepoTarget(cmd, cwd) {
  let base = cmd.chdir ? pathResolve2(cwd || "/", cmd.chdir) : cwd;
  let gitDir = null;
  let workTree = null;
  for (const assignment of cmd.env ?? []) {
    const m = assignment.match(/^(GIT_DIR|GIT_WORK_TREE)=(.*)$/);
    if (m?.[1] === "GIT_DIR")
      gitDir = m[2];
    if (m?.[1] === "GIT_WORK_TREE")
      workTree = m[2];
  }
  const args = cmd.args;
  for (let i = 0;i < args.length && args[i].startsWith("-"); i++) {
    const eq = args[i].match(/^(--git-dir|--work-tree)=(.*)$/);
    const option = eq ? eq[1] : args[i];
    const value = eq ? eq[2] : args[i + 1];
    if (!eq && GIT_GLOBAL_VALUE_OPTS.has(option))
      i += 1;
    if (value === undefined)
      continue;
    if (option === "-C")
      base = pathResolve2(base || "/", value);
    else if (option === "--git-dir")
      gitDir = value;
    else if (option === "--work-tree")
      workTree = value;
  }
  const at = (p) => pathResolve2(base || "/", p);
  return { gitDir: gitDir === null ? null : at(gitDir), workDir: workTree === null ? base : at(workTree) };
}
function clusterSets(arg, flag, valueFlags) {
  if (!/^-[^-]/.test(arg))
    return false;
  for (const c of arg.slice(1)) {
    if (c === flag)
      return true;
    if (valueFlags.includes(c))
      return false;
  }
  return false;
}
var STAGE_EVERYTHING_PATHSPECS = new Set([".", "./", ":/", ":/.", "*"]);
function stagesEverything(args) {
  const i = gitSubcommandIndex(args);
  const sub = args[i];
  const rest = args.slice(i + 1);
  if (sub === "add" || sub === "stage") {
    const all = rest.find((a) => a === "--all" || a === "--update" || STAGE_EVERYTHING_PATHSPECS.has(a) || clusterSets(a, "A", "") || clusterSets(a, "u", ""));
    return all ? `git ${sub} ${all}` : null;
  }
  if (sub === "commit") {
    const all = rest.find((a) => a === "--all" || clusterSets(a, "a", "mFCctSu"));
    return all ? `git commit ${all}` : null;
  }
  return null;
}
function stageAllDuringConflictReason(cmd, cwd) {
  if (cmd.name !== "git")
    return null;
  const form = stagesEverything(cmd.args);
  if (!form)
    return null;
  const { gitDir, workDir } = gitRepoTarget(cmd, cwd);
  if (!gitDir && !workDir)
    return null;
  const operation = gitDir ? operationInGitDir(gitDir) : inProgressGitOperation(workDir);
  if (!operation)
    return null;
  return `${form} during an in-progress ${operation} stages conflicted files with their markers. ` + "Stage the resolved paths by name (git add <path>...), or abort the operation.";
}
function hasShortFlag(args, ch, valueFlags = "") {
  return args.some((a) => /^-[A-Za-z0-9]/.test(a) && clusterSets(a, ch, valueFlags));
}
var GIT_PUSH_VALUE_OPTS = new Set(["-o", "--push-option", "--repo", "--receive-pack", "--exec"]);
var GIT_PUSH_SHORT_VALUE_FLAGS = "o";
function pushArgsWithoutValues(args) {
  const out = [];
  for (let i = 0;i < args.length; i++) {
    if (args[i] === "--")
      return [...out, ...args.slice(i)];
    if (GIT_PUSH_VALUE_OPTS.has(args[i])) {
      i++;
      continue;
    }
    out.push(args[i]);
  }
  return out;
}
var AWS_GLOBAL_VALUE_OPTS = new Set([
  "--profile",
  "--region",
  "--output",
  "--endpoint-url",
  "--query",
  "--ca-bundle",
  "--cli-read-timeout",
  "--cli-connect-timeout",
  "--color",
  "--cli-binary-format"
]);
function awsServiceAndOperation(args) {
  const positional = [];
  let opIndex = -1;
  for (let i = 0;i < args.length && positional.length < 2; i++) {
    const a = args[i];
    if (!a.startsWith("-")) {
      positional.push(a);
      if (positional.length === 2)
        opIndex = i;
    } else if (AWS_GLOBAL_VALUE_OPTS.has(a))
      i++;
  }
  return [positional[0] ?? "", positional[1] ?? "", opIndex];
}
var PSQL_BACKSLASH_TO_LINE_END = /\\[^\s\\][^\n]*/g;
function psqlRoleMeta(input) {
  const text = metaSkeleton(withoutCopyData(input));
  const password = /\\password\b[^\n]*/.exec(text);
  return password ? { pattern: "ALTER ROLE", statement: `${password[0].trim()} sets a role's password` } : null;
}
var PSQL_COPY_FROM_STDIN = /\bCOPY\b[^;]*?\bFROM\s+STDIN\b[^;]*;[^\n]*\n/gi;
function withoutCopyData(input) {
  let out = "";
  let rest = input;
  PSQL_COPY_FROM_STDIN.lastIndex = 0;
  for (let m = PSQL_COPY_FROM_STDIN.exec(rest);m; m = PSQL_COPY_FROM_STDIN.exec(rest)) {
    const head = m.index + m[0].length;
    const skeleton = sqlSkeleton(rest.slice(0, head), false, true).skeleton;
    if (!/^COPY\b/i.test(skeleton.slice(m.index)))
      continue;
    const end = /^\\\.[ \t]*$/m.exec(rest.slice(head));
    if (!end)
      break;
    out += rest.slice(0, head);
    rest = rest.slice(head + end.index + end[0].length);
    PSQL_COPY_FROM_STDIN.lastIndex = 0;
  }
  return out + rest;
}
function psqlStatementTexts(input) {
  const text = withoutCopyData(input);
  if (!text.includes("\\"))
    return [text];
  const separated = text.replace(/\\\\/g, `
`);
  return [text, separated.replace(PSQL_BACKSLASH_TO_LINE_END, ""), separated.replace(PSQL_BACKSLASH_TO_LINE_END, ";")];
}
var CF_DESTRUCTIVE_VERB = /^(?:[a-z]+-)*(?:delete|purge|destroy|remove|reset|revoke|roll|rollback|terminate|clear|rotate|invalidate|replace)(?:[-A-Z][-A-Za-z]*)?$/;
var DISK_DEVICE = /\/dev\/(?:sd|hd|vd|xvd|nvme|mmcblk|md\d|dm-|loop|nbd|rbd|zd|disk\/|mapper\/|(?:mem|kmem|port|root)\b)/;
var DEVICE_READERS = new Set(["lsblk", "blkid", "df", "ls", "stat", "findmnt", "file", "smartctl", "udevadm", "readlink", "realpath"]);
function diskDeviceWrite(cmd) {
  const line = (cmd.script?.command ?? "").replace(/["'\\]/g, "");
  if (!DISK_DEVICE.test(line))
    return null;
  const quiet = line.replace(/[ \t][12]?>[ \t]*\/dev\/null\b/g, " ").trim();
  const reader = quiet.split(/[ \t]+/)[0];
  if (!/[;&|<>`$(){}\n\r]/.test(quiet) && DEVICE_READERS.has(reader) && cmd.name === reader)
    return null;
  return "This command line names a disk device, and a write to one overwrites it: whatever was on it can't be recovered.";
}
function checkGatedCommand(cmd) {
  return gatedHold(cmd)?.reason ?? null;
}
var AGENT_FIXES = { "snow-template": SNOW_TEMPLATE_FIX, "snow-template-include": SNOW_TEMPLATE_INCLUDE_FIX };
function gatedHold(cmd) {
  const hold = gatedCommandReason(cmd);
  return hold === null || typeof hold !== "string" ? hold : { reason: hold };
}
function gatedCommandReason(cmd) {
  const { name, args } = cmd;
  const unreadOption = name === "psql" || name === "snow" ? unreadSqlExpansion(cmd, false, true) : null;
  if (unreadOption)
    return unreadSqlReason(name === "psql" ? "PostgreSQL" : "Snowflake", unreadOption);
  const device = diskDeviceWrite(cmd);
  if (device)
    return device;
  const interpreter = interpreterDbReason(cmd);
  if (interpreter)
    return interpreter;
  const sqlDialect = SQL_CLIS[name] ?? (name === "snow" && args[0] === "sql" ? "Snowflake" : null);
  if (sqlDialect) {
    const input = sqlInputFor(cmd);
    if (input.unreadable)
      return `${sqlDialect} SQL input (${input.unreadable}) can't be checked: too large, too many included files, more text than the guard traces, or not readable before the line runs.`;
    const program = clientProgramGate(cmd);
    if (program)
      return program;
    if (name === "snow" && snowTemplating(cmd).some((t) => t === "JINJA" || t === "ALL")) {
      return "Snowflake SQL with Jinja templating can't be checked: snow renders it into new SQL before it runs.";
    }
    if (name === "snow" && input.texts.some((t) => unfilledSnowTemplate(t, cmd))) {
      const unread = unreadSqlExpansion(cmd);
      if (unread)
        return unreadSqlReason(sqlDialect, unread);
      return { reason: SNOW_TEMPLATE_UNCHECKED, code: "snow-template" };
    }
    if (name === "snow" && input.templatedInclude)
      return { reason: SNOW_TEMPLATE_INCLUDE_FIX, code: "snow-template-include" };
    if (name === "snow" && input.texts.some((t) => /!(?:source|load)\s+\w+:\/\//i.test(t))) {
      return "Snowflake SQL that snow fetches from a URL (!source/!load) can't be checked before it runs.";
    }
    const egress = sqlEgressOf(cmd);
    if (egress?.definite)
      return egress.reason;
    for (const text of input.texts) {
      for (const statements of name === "psql" ? psqlStatementTexts(text) : name === "snow" ? [snowTempTablesAsSelect(text)] : [text]) {
        const snow = name === "snow" ? snowLexed(statements) : null;
        const matched = snow?.exact ? findDestructiveSqlStatement(snow.text, 0, false, true) : findDestructiveSqlStatement(statements) ?? (snow ? destructiveKeywordAnywhere(statements) : null);
        if (matched) {
          return `Destructive ${sqlDialect} SQL detected (${matched.pattern}) \u2014 ${matched.statement}`;
        }
      }
    }
    if (name === "psql" || name === "snow") {
      const write = firstSqlWrite(cmd, input.texts);
      if (write)
        return `${sqlDialect} ${SQL_WRITE} (${write.pattern}) \u2014 ${write.statement}`;
      const unread = unreadSqlExpansion(cmd, false);
      if (unread)
        return unreadSqlReason(sqlDialect, unread);
    }
    for (const text of name === "psql" ? input.texts : []) {
      const meta = psqlRoleMeta(text);
      if (meta)
        return `Destructive ${sqlDialect} SQL detected (${meta.pattern}) \u2014 ${meta.statement}`;
      for (const statements of psqlStatementTexts(text)) {
        const matched = findDestructiveSqlStatement(statements, 0, false, false, true);
        if (matched)
          return `Destructive ${sqlDialect} SQL detected (${matched.pattern}) \u2014 ${matched.statement}`;
      }
    }
    const unread = unreadSqlExpansion(cmd);
    if (unread)
      return unreadSqlReason(sqlDialect, unread);
  }
  if ((name === "mongosh" || name === "mongo") && args.some((a) => DESTRUCTIVE_MONGO.test(a))) {
    return "Destructive MongoDB command detected (drop/deleteMany/remove).";
  }
  if (name === "redis-cli" && args.some((a) => /^(?:FLUSHDB|FLUSHALL)$/i.test(a))) {
    return "Destructive Redis command detected (FLUSHDB/FLUSHALL).";
  }
  if ((name === "createuser" || name === "dropuser") && !["--help", "-?", "--version", "-V"].includes(args[0])) {
    return `${name} ${name === "createuser" ? "creates" : "drops"} a PostgreSQL role, which the whole cluster holds`;
  }
  if (name === "dropdb" && !["--help", "-?", "--version", "-V"].includes(args[0])) {
    return "dropdb drops a whole PostgreSQL database";
  }
  if (name === "pg_restore" && pgRestoreWrites(args)) {
    const opts = pgRestoreOptions(args) ?? [];
    if (opts.some(([o]) => o === "--clean") && opts.some(([o]) => o === "--create" || o === "-C")) {
      return "pg_restore --clean --create drops and recreates the whole PostgreSQL database the archive names, which is not the -d one it connects to first; the archive chooses which database it replaces.";
    }
    if (opts.some(([o]) => o === "--create" || o === "-C")) {
      return `pg_restore --create creates the PostgreSQL database the archive names and restores into it; the -d database is only where it connects first: ${SQL_WRITE}.`;
    }
    return opts.some(([o]) => o === "--clean") ? "pg_restore --clean drops each object it restores into a PostgreSQL database before recreating it." : `pg_restore writes into a PostgreSQL database: ${SQL_WRITE}.`;
  }
  if (name === "aws") {
    const [service, operation] = awsServiceAndOperation(args);
    if (service === "s3" && ["rm", "rb"].includes(operation)) {
      return "Destructive AWS S3 command (rm/rb).";
    }
    if (/^(?:terminate|delete)/.test(operation || "")) {
      return "Destructive AWS CLI command detected.";
    }
  }
  if (name === "gcloud" && args.includes("delete")) {
    return "Destructive gcloud command detected.";
  }
  if (name === "gsutil" && ["rm", "rb"].includes(args[0])) {
    return "Destructive gsutil command (rm/rb).";
  }
  if (name === "az" && args.includes("delete")) {
    return "Destructive Azure CLI command detected.";
  }
  if (name === "doctl" && args.some((a) => a === "delete" || a === "destroy")) {
    return "Destructive DigitalOcean CLI command detected.";
  }
  if (name === "terraform") {
    const command = args.find((a) => !a.startsWith("-"));
    if (command === "destroy")
      return "Destructive Terraform command (destroy).";
    if (command === "apply" && args.some((a) => /^--?auto-approve(?:=true)?$/.test(a))) {
      return "Destructive Terraform command (apply -auto-approve).";
    }
  }
  if (name === "pulumi" && args[0] === "destroy")
    return "Pulumi destroy detected.";
  if (name === "cdk" && args[0] === "destroy")
    return "CDK destroy detected.";
  if (name === "kubectl" && kubectlDeletes(args) !== null) {
    return "Destructive kubectl command.";
  }
  if (name === "docker") {
    if (["rm", "rmi"].includes(args[0]))
      return "Destructive Docker command.";
    if (args[0] === "system" && args[1] === "prune")
      return "Destructive Docker command.";
    if (["volume", "container", "image"].includes(args[0]) && (args[1] === "rm" || args[0] === "volume" && args[1] === "prune")) {
      return "Destructive Docker command.";
    }
  }
  if (name === "helm" && ["uninstall", "delete"].includes(args[0])) {
    return "Destructive Helm command.";
  }
  const platformVerbs = name === "render" ? undefined : PLATFORM_DESTRUCTIVE[name];
  if (platformVerbs && args.some((a) => platformVerbs.has(a))) {
    return `Destructive ${name} CLI command.`;
  }
  if (name === "render") {
    const egress = sqlEgressOf(cmd);
    if (egress?.definite)
      return egress.reason;
    const change = renderChangeReason(args);
    if (change)
      return change;
  }
  if (name === "heroku" && args.some((a) => a === "destroy" || a === "pg:reset" || a.includes(":destroy"))) {
    return "Destructive Heroku CLI command.";
  }
  if (name === "vercel" && ["remove", "rm"].includes(args[0])) {
    return "Destructive Vercel CLI command.";
  }
  if (name === "netlify" && args.some((a) => a === "sites:delete")) {
    return "Destructive Netlify CLI command.";
  }
  if (name === "supabase") {
    if (args.includes("delete"))
      return "Destructive Supabase CLI command.";
    if (args[0] === "db" && args[1] === "reset")
      return "Destructive Supabase CLI command.";
  }
  if (name === "gh" && args[0] === "repo" && args[1] === "delete") {
    return "Destructive GitHub CLI command (repo delete).";
  }
  if (name === "wrangler" && args.includes("delete")) {
    return "Destructive Cloudflare Wrangler command.";
  }
  if ((name === "cf" || name === "cloudflare") && !["cli", "schema"].includes(args[0]) && !args.includes("--dry-run") && !args.includes("--help") && !args.includes("-h")) {
    const operation = args.find((a) => !a.startsWith("-") && CF_DESTRUCTIVE_VERB.test(a));
    if (operation)
      return `Destructive Cloudflare cf command (${operation}).`;
  }
  if (name === "firebase" && args.some((a) => ["projects:delete", "firestore:delete", "hosting:disable"].includes(a))) {
    return "Destructive Firebase CLI command.";
  }
  if (name === "git") {
    const i = gitSubcommandIndex(args);
    if (args[i] === "push" && !gitOnlyPrints(args)) {
      const pushArgs = pushArgsWithoutValues(args.slice(i + 1));
      const end = pushArgs.indexOf("--");
      const options = end === -1 ? pushArgs : pushArgs.slice(0, end);
      if (options.includes("--force") || hasShortFlag(options, "f", GIT_PUSH_SHORT_VALUE_FLAGS)) {
        return "git push --force rewrites remote history. Use --force-with-lease (refuses to clobber unseen work) or get approval.";
      }
      if (options.includes("--mirror")) {
        return "git push --mirror force-updates every remote ref.";
      }
      if (options.includes("--prune")) {
        return "git push --prune deletes every remote ref, in the refspecs pushed, that has no local counterpart.";
      }
      if (options.includes("--delete") || hasShortFlag(options, "d", GIT_PUSH_SHORT_VALUE_FLAGS) || pushArgs.some((a) => (a.startsWith(":") || a.startsWith("+")) && a.length > 1)) {
        return "git push deleting or force-updating a remote ref (+/: refspec, --delete).";
      }
    }
  }
  const cleanArgs = name === "git" && args[gitSubcommandIndex(args)] === "clean" ? args.slice(gitSubcommandIndex(args) + 1) : name === "git-clean" ? args : null;
  if (cleanArgs) {
    const clean = parseGitClean(cleanArgs);
    const end = cleanArgs.indexOf("--");
    const literal = cleanArgs.slice(0, end < 0 ? undefined : end).every((a) => /^[\w@%+=:,./ -]*$/.test(a));
    const onlyPrints = name === "git" && gitOnlyPrints(args);
    if (!onlyPrints && (!clean.dryRun && !clean.help || !literal)) {
      return "git clean permanently deletes untracked files (with -x, ignored ones such as .env too). They skip the trash and cannot be recovered.";
    }
  }
  if (name === "trash-rm" || name === "trash-empty") {
    const readOnlyFlag = (a) => a === "-h" || a === "--help" || a === "--version" || a === "--dry-run";
    const readOnly = name === "trash-empty" && args.some(readOnlyFlag) && args.every((a) => readOnlyFlag(a) || /^\d+$/.test(a));
    if (!readOnly) {
      return name === "trash-rm" ? "trash-rm permanently deletes the trashed items it matches. They cannot be restored." : "trash-empty permanently deletes everything in the trash. It cannot be restored.";
    }
  }
  const dbt = dbtCommandOf(cmd);
  const dbtCommand = dbt ? dbtSubcommand(dbt.args) : undefined;
  if (dbt && ["run", "build"].includes(dbtCommand ?? "") && dbt.args.some((a) => a === "--full-refresh" || a === "-f")) {
    return "dbt --full-refresh drops and recreates tables.";
  }
  if (dbt && dbtCommand === "run-operation") {
    const reason = dbtMacroReason(dbt);
    if (reason)
      return reason;
  }
  if (dbt && dbtCommand === "test" && dbtStoresFailures(dbt) && !dbt.args.some((a) => a === "--help" || a === "-h")) {
    return `dbt test ${DBT_WRITE}.`;
  }
  if (name === "snow" && !args.some((a) => a === "--help" || a === "-h")) {
    if (args[0]?.startsWith("-") && !/^(?:--version|--info|--install-completion|--show-completion)$/.test(args[0]) && args.some((a) => /^(?:sql|stage|git|object)$/.test(a))) {
      return `snow takes an option before its command that the guard doesn't read, so what it runs can't be checked: ${SQL_WRITE}.`;
    }
    const snowStep = snowCommandReason(args);
    if (snowStep)
      return snowStep;
  }
  if (dbt && dbtCommand && DBT_WRITE_SUBCOMMANDS.has(dbtCommand) && !dbt.args.some((a) => a === "--help" || a === "-h") && !(dbtCommand === "run-operation" && dbtMacrosRead(dbt))) {
    return `dbt ${dbtCommand} ${DBT_WRITE}.`;
  }
  if (name === "dd" && args.some((a) => a.startsWith("if=")) && !ddWritesOnlyHere(cmd)) {
    return "dd with input file \u2014 potential disk overwrite.";
  }
  const override = operatorOverrideFlag(cmd);
  if (override === OVERRIDE_UNCHECKED) {
    return "This command line names a safety-override flag and has more variable expansions than the guard traces, so it can't tell whether the command passes the flag.";
  }
  if (override) {
    return `${OPERATOR_OVERRIDE_LEAD} (${override}): the tool put that check there to stop a run like this, and only a person may decide to go past it.`;
  }
  if (EXPORTERS.has(name) && exportsRiskyConfig(cmd))
    return GIT_RISKY_CONFIG;
  if (gitSetsRiskyConfig(cmd) || runsGitConfigUnseen(cmd))
    return GIT_RISKY_CONFIG;
  if (name === "git") {
    if (gitMovesExecPath(cmd)) {
      return GIT_EXEC_PATH_MOVED;
    }
    const alias = gitAlias(cmd);
    if (alias) {
      return `git ${alias} ${GIT_NOT_OWN_COMMAND} or a git-${alias} program, either of which can stand for any command (push --force, clean -fdx). Write out the command it stands for.`;
    }
  }
  return null;
}
var OPERATOR_OVERRIDE_FLAGS = ["--accept-drop", "--allow-drop", "--skip-guard", "--skip-guards", "--no-verify", "--force-publish"];
var OPERATOR_OVERRIDE_LEAD = "This command overrides a safety check the tool itself applies";
var TEXT_SEARCHERS = new Set(["grep", "egrep", "fgrep", "rg", "ag", "ack"]);
var GIT_COMMIT_VALUE_CLUSTER = /^-[A-Za-z]*[mFCct]$/;
var OVERRIDE_UNCHECKED = Symbol("override unchecked");
function overrideFlagNamedOnLine(cmd) {
  const line = (cmd.script?.command ?? cmd.raw).replace(/["'\\]/g, "");
  return OPERATOR_OVERRIDE_FLAGS.some((f) => line.includes(f));
}
function operatorOverrideFlag(cmd) {
  if (TEXT_SEARCHERS.has(cmd.name))
    return null;
  const words = argumentWords(cmd, true);
  const commit = cmd.name === "git" && cmd.args[gitSubcommandIndex(cmd.args)] === "commit" ? gitSubcommandIndex(cmd.args) : -1;
  for (let i = 0;i < cmd.args.length; i++) {
    const before = cmd.args[i - 1];
    if (commit >= 0 && i > commit + 1 && (GIT_COMMIT_VALUE_LONG.has(before) || GIT_COMMIT_VALUE_CLUSTER.test(before)))
      continue;
    const expansion = words[i] ? expandWords([words[i]], cmd) : [];
    if (expansion === null && overrideFlagNamedOnLine(cmd))
      return OVERRIDE_UNCHECKED;
    const expanded = expansion?.[0];
    const quoted = words[i] && /^(?:"(?:[^"\\]|\\[\s\S])*"|'[^']*')$/.test(words[i].word);
    const whole = expanded !== undefined && quoted ? [cmd.args[i], expanded] : [cmd.args[i]];
    const flag = OPERATOR_OVERRIDE_FLAGS.find((f) => whole.some((t) => t === f || t.startsWith(`${f}=`)) || expanded !== undefined && !quoted && new RegExp(`(?:^|[^\\w-])${f}(?:$|[^\\w-])`).test(expanded));
    if (flag)
      return flag;
  }
  return null;
}
function overrideStep(cmd, flag) {
  const verbs = cmd.args.filter((a) => /^[a-z][\w:-]*$/i.test(a)).slice(0, 2);
  const run = [cmd.name, ...verbs].join(" ");
  return {
    label: `Run ${run} with ${flag}`,
    lines: [`If you approve: it runs with ${code(flag)}, so the tool skips a safety check it applies on its own.`],
    plain: {
      what: `Runs ${code(run)} with ${code(flag)}, which overrides a safety check the tool itself applies`,
      loss: "the check is there to stop a run like this one, so find out what it would have refused before approving"
    }
  };
}
var DD_LOCAL_REDIRECTS = /^(?:\s+[12]?>>?\s*(?:\/dev\/null|(?!\.\.(?:\/|\s|$))[\w.,+-][\w.,+-]*(?:\/(?!\.\.(?:\/|\s|$))[\w.,+-]+)*))*\s*$/;
function ddWritesOnlyHere(cmd) {
  const { args, script } = cmd;
  if (!script || cmd.chdir)
    return false;
  if (args.some((a) => a.startsWith("of=") || !/^[\w=.,/+:-]+$/.test(a)))
    return false;
  const line = script.command.trim();
  return line.startsWith(cmd.raw) && DD_LOCAL_REDIRECTS.test(line.slice(cmd.raw.length));
}
var STATEMENT_MAX_CHARS = 4000;
function splitsLikeSnow(sql) {
  return !/[$`\\\u0085\x1c-\x1f]|\r(?!\n)|\/\/|\/\*|;\s*>|->>|(?=!)(?<=^\s*)!/m.test(sql);
}
var SNOWFLAKE_TEMP_TABLE_REPLACE = /\bCREATE[ \t]+OR[ \t]+REPLACE[ \t]+TEMP(?:ORARY)?[ \t]+TABLE\b/gi;
function snowTempTablesAsSelect(sql) {
  return sql.replace(SNOWFLAKE_TEMP_TABLE_REPLACE, (m) => "SELECT".padEnd(m.length)).replace(/^([ \t]*!.*)\n/gm, (_m, line) => `${line};
`);
}
var UNANCHORED_DESTRUCTIVE_SQL = [
  ...DESTRUCTIVE_SQL_PATTERNS.map((p) => ({ rx: new RegExp(p.rx.source.replace(/^\^/, "\\b"), "i"), label: p.label })),
  { rx: /\bUPDATE\b[\s\S]*\bSET\b/i, label: "UPDATE" }
];
function destructiveKeywordAnywhere(sql) {
  const fromFile = sql.replace(/\r(?!\n)/g, `
`);
  return keywordAnywhereIn(sql) ?? (fromFile !== sql ? keywordAnywhereIn(fromFile) : null);
}
function keywordAnywhereIn(sql) {
  const lexed = snowLexed(sql).text;
  const scanned = findDestructiveSqlStatement(lexed);
  if (scanned)
    return scanned;
  const collapsed = sql.replace(/\/\*[\s\S]*?(?:\*\/|$)|(?:--|\/\/)[^\n]*/g, " ");
  for (const text of [sql, collapsed, lexed]) {
    for (const { rx, label } of UNANCHORED_DESTRUCTIVE_SQL) {
      const m = rx.exec(text);
      if (m)
        return { pattern: label, statement: oneLine(text.slice(m.index, m.index + 200)) };
    }
  }
  return null;
}
function snowLexed(sql, spliced = false, verbatim = false) {
  let exact = !/[\u0085\x1c-\x1f]|\r(?!\n)|;\s*>|(?=!)(?<=^\s*)!/m.test(sql);
  let out = "";
  let i = 0;
  while (i < sql.length) {
    const c = sql[i];
    const c2 = sql.slice(i, i + 2);
    let end;
    if (c2 === "//" && sql[i - 1] === ":") {
      exact = false;
      out += c2;
      i += 2;
      continue;
    }
    if (c2 === "--" || c2 === "//") {
      const nl = sql.indexOf(`
`, i);
      const to = nl < 0 ? sql.length : nl;
      out += spliced ? "" : " ";
      i = to;
      continue;
    }
    if (c2 === "/*") {
      const close = sql.indexOf("*/", i + 2);
      if (close < 0 || sql.slice(i + 2, close).includes("/*"))
        exact = false;
      i = close < 0 ? sql.length : close + 2;
      if (spliced && /\S/.test(out.slice(-1)) && /\S/.test(sql[i] ?? ""))
        exact = false;
      out += spliced ? "" : " ";
      continue;
    }
    if (c === "$" && /[\w$]/.test(sql[i - 1] ?? ""))
      exact = false;
    if (c2 === "$$") {
      const close = sql.indexOf("$$", i + 2);
      if (close < 0)
        exact = false;
      end = close < 0 ? sql.length : close + 2;
    } else if (c === "'" || c === '"') {
      let literal = c;
      end = i + 1;
      while (end < sql.length && sql[end] !== c) {
        if (c === "'" && sql[end] === "\\" && end + 1 < sql.length) {
          literal += sql[end + 1] === "'" ? "''" : sql.slice(end, end + 2);
          end += 2;
        } else {
          if (sql[end] === "\\")
            exact = false;
          literal += sql[end++];
        }
      }
      if (end >= sql.length)
        exact = false;
      out += verbatim ? sql.slice(i, end + 1) : literal + (end < sql.length ? c : "");
      i = Math.min(end + 1, sql.length);
      continue;
    } else if (c === "`" || c === "$" && DOLLAR_TAG.test(sql.slice(i))) {
      out += verbatim ? c : " ";
      i++;
      continue;
    } else {
      if (c === "\\")
        exact = false;
      end = i + 1;
    }
    out += sql.slice(i, end);
    i = end;
  }
  return { text: out, exact };
}
function statementStart(segment) {
  const skip = (at) => at + segment.slice(at).length - segment.slice(at).trimStart().length;
  let at = skip(0);
  for (let i = 0;i < BLOCK_LEAD_MAX_STRIPS; i++) {
    const m = BLOCK_LEAD.exec(segment.slice(at));
    if (!m?.[0])
      break;
    at = skip(at + m[0].length);
  }
  return at;
}
function sqlStatements(sql, outerParsed = true, { skeleton, openAt } = sqlSkeleton(sql)) {
  const out = [];
  let offset = 0;
  for (const segment of skeleton.split(";")) {
    const end = offset + segment.length;
    const start = offset + statementStart(segment);
    out.push({
      segment,
      original: sql.slice(offset, end).trim(),
      text: sql.slice(start, end).trimEnd(),
      skeleton: skeleton.slice(start, end).trimEnd(),
      parsed: outerParsed && (openAt < 0 || end <= openAt)
    });
    offset = end + 1;
  }
  return out;
}
function destructiveStatements(sql, depth = 0, outerParsed = true, plpgsql = false, postgres = false) {
  if (!SQL_PREFILTER.test(sql))
    return [];
  if (depth > SQL_RECURSION_LIMIT) {
    const text = sql.trim();
    return [{ pattern: UNREADABLE_EXECUTE_IMMEDIATE, statement: text, text, skeleton: stripSqlLiteralsAndComments(text), parsed: false }];
  }
  const found = [];
  const lexed = sqlSkeleton(sql, false, postgres);
  for (const { segment, original, text, skeleton, parsed } of sqlStatements(sql, outerParsed, lexed)) {
    for (const { body, isCTE } of decomposeSqlSegment(segment)) {
      const match = checkSqlBody(body, isCTE, postgres);
      if (match) {
        found.push({ pattern: match.pattern, statement: original, text, skeleton, parsed });
        break;
      }
    }
  }
  const dynamic = findExecuteImmediateLiterals(sql, lexed.skeleton, { plpgsql });
  for (const { start, end, label } of dynamic.unreadable) {
    const text = sql.slice(start, end).trimEnd();
    found.push({ pattern: label, statement: text.trim(), text, skeleton: lexed.skeleton.slice(start, start + text.length), parsed: false });
  }
  for (const literal of dynamic.literals) {
    found.push(...destructiveStatements(literal.body, depth + 1, outerParsed && lexed.openAt < 0, literal.plpgsql, postgres));
  }
  return found;
}
var INTERPRETERS = /^(?:python(?:\d+(?:\.\d+)?)?|pypy3?|node(?:js)?|bun|deno|tsx|ts-node(?:-esm)?|esno|ruby|perl)$/;
var INTERPRETER_RUNNERS = new Set(["uv", "poetry", "pipenv", "pdm", "rye", "hatch"]);
var PY_DRIVER_MODULE = /^(?:snowflake(?:\.connector|\.snowpark)?|psycopg2?|asyncpg|pg8000|sqlalchemy|databricks\.sql)(?:\.|$)/;
var JS_DRIVERS = /^(?:pg|postgres|snowflake-sdk|knex|kysely|@neondatabase\/serverless|@vercel\/postgres|slonik|pg-promise|duckdb)$/;
var DB_CLIENT_LAUNCH = /\b(?:subprocess\.\w+|os\.(?:system|popen)|check_output|check_call|Popen|exec(?:Sync|File(?:Sync)?)?|spawn(?:Sync)?|Bun\.spawn|Deno\.Command|system)\s*\(\s*(?:\[\s*)?[fr]?['"`](?:psql|snow|pg_restore|dropdb)\b|Bun\.\$`\s*(?:psql|snow)\b|\[\s*['"](?:psql|snow|pg_restore|dropdb)['"]\s*,(?!(?:\s*['"][\w.]+['"]\s*,)+\s*['"][\w.]+['"]\s*,?\s*\])/;
var CODE_LITERAL = /[rRbBfFuU]{0,2}(?:"""[\s\S]*?"""|'''[\s\S]*?'''|"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|`(?:[^`\\]|\\[\s\S])*`)/g;
var SQL_STATEMENT_SHAPE = /^\s*(?:(?:--[^\n]*\n|\/\*[\s\S]*?\*\/)\s*)*(?:INSERT\s+(?:INTO|OVERWRITE|ALL|FIRST)\b|EXPLAIN\b|REFRESH\s+MATERIALIZED\b|COMMIT\s+PREPARED\b|UPDATE\s+(?:ONLY\s+)?(?:"[^"\n]+"|[^\s"]+)(?:\.(?:"[^"\n]+"|[^\s".]+))*\s+(?:AS\s+\w+\s+|\w+\s+)?SET\b|DELETE\s+FROM\b|MERGE\s+INTO\b|COMMENT\s+(?:IF\s+EXISTS\s+)?ON\b|(?:CREATE|ALTER|DROP|UNDROP)\s+(?:OR\s+REPLACE\s+)?[A-Z]+\b\s+\S|TRUNCATE\s+\S|(?:GRANT|REVOKE)\s+[\s\S]*\b(?:ON|TO|FROM)\b|COPY\s+(?:INTO\s+)?\S+[\s\S]*\b(?:FROM|TO)\b|CALL\s+\S+\s*\(|PUT\s+'?file:|GET\s+@|REMOVE\s+@|EXECUTE\s+IMMEDIATE\b|DO\s+\$|SELECT\b|WITH\b|BEGIN\b)/i;
function codeLiteralsAt(code) {
  return [...code.matchAll(CODE_LITERAL)].map((m) => {
    const quote = /("""|'''|["'`])/.exec(m[0]);
    const prefix = m[0].slice(0, quote.index).toLowerCase();
    const body = m[0].slice(quote.index + quote[1].length, m[0].length - quote[1].length);
    return { body: prefix.includes("f") || quote[1] === "`" ? body.replace(/\$?\{[^{}]*\}/g, "x") : body, index: m.index };
  });
}
function launchesDbClient(code) {
  if (!DB_CLIENT_LAUNCH.test(code))
    return false;
  if (/\b(?:exec|eval|compile|Function|runInThisContext|runInNewContext)\s*\(|\brunpy\b/.test(code))
    return true;
  const spans = [...code.matchAll(CODE_LITERAL)].filter((m) => !(m[0].includes("${") || /^[rRbBuU]?[fF]/.test(m[0]) && m[0].includes("{"))).map((m) => [m.index, m.index + m[0].length]);
  const launch = new RegExp(DB_CLIENT_LAUNCH.source, "g");
  for (const m of code.matchAll(launch))
    if (!spans.some(([s, e]) => m.index > s && m.index < e))
      return true;
  return false;
}
function importsDbDriver(name, code) {
  if (/^(?:python|pypy)/.test(name)) {
    const source = code.replace(/"""[\s\S]*?"""|'''[\s\S]*?'''/g, "").replace(/;/g, `
`);
    for (const m of source.matchAll(/^[ \t]*(?:import[ \t]+([^#\n;]+)|from[ \t]+([\w.]+)[ \t]+import\b)/gm)) {
      const modules = m[1] !== undefined ? m[1].split(",").map((part) => part.trim().split(/\s+/)[0]) : [m[2]];
      if (modules.some((mod) => PY_DRIVER_MODULE.test(mod)))
        return true;
    }
    return false;
  }
  for (const m of code.matchAll(/(?:\bfrom\s*|\bimport\s*\(?\s*|\brequire\s*\(\s*)(['"`])([^'"`\n]+)\1/g))
    if (JS_DRIVERS.test(m[2]))
      return true;
  return false;
}
function interpreterOf(cmd) {
  if (INTERPRETERS.test(cmd.name))
    return { name: cmd.name, args: cmd.args };
  if (!INTERPRETER_RUNNERS.has(cmd.name) || cmd.args[0] !== "run")
    return null;
  const at = cmd.args.findIndex((a, i) => i > 0 && !a.startsWith("-"));
  return at > 0 && INTERPRETERS.test(cmd.args[at]) ? { name: cmd.args[at], args: cmd.args.slice(at + 1) } : null;
}
var NODE_VALUE_OPTIONS = new Set([
  "--allow-fs-read",
  "--allow-fs-write",
  "--build-snapshot-config",
  "--conditions",
  "--cpu-prof-dir",
  "--cpu-prof-interval",
  "--cpu-prof-name",
  "--debug-port",
  "--diagnostic-dir",
  "--disable-proto",
  "--disable-warning",
  "--dns-result-order",
  "--env-file",
  "--env-file-if-exists",
  "--eval",
  "--experimental-config-file",
  "--experimental-default-type",
  "--experimental-loader",
  "--experimental-sea-config",
  "--experimental-test-isolation",
  "--heap-prof-dir",
  "--heap-prof-interval",
  "--heap-prof-name",
  "--heapsnapshot-near-heap-limit",
  "--heapsnapshot-signal",
  "--icu-data-dir",
  "--import",
  "--input-type",
  "--inspect-port",
  "--inspect-publish-uid",
  "--loader",
  "--localstorage-file",
  "--max-http-header-size",
  "--max-old-space-size-percentage",
  "--network-family-autoselection-attempt-timeout",
  "--openssl-config",
  "--redirect-warnings",
  "--report-dir",
  "--report-directory",
  "--report-filename",
  "--report-signal",
  "--require",
  "--run",
  "--secure-heap",
  "--secure-heap-min",
  "--snapshot-blob",
  "--test-concurrency",
  "--test-coverage-branches",
  "--test-coverage-exclude",
  "--test-coverage-functions",
  "--test-coverage-include",
  "--test-coverage-lines",
  "--test-name-pattern",
  "--test-reporter",
  "--test-reporter-destination",
  "--test-shard",
  "--test-skip-pattern",
  "--test-timeout",
  "--title",
  "--tls-cipher-list",
  "--tls-keylog",
  "--trace-event-categories",
  "--trace-event-file-pattern",
  "--trace-require-module",
  "--unhandled-rejections",
  "--use-largepages",
  "--v8-pool-size",
  "--watch-kill-signal",
  "--watch-path",
  "-C",
  "-e",
  "-r"
]);
var BUN_VALUE_OPTIONS = new Set([
  "--conditions",
  "--config",
  "--console-depth",
  "--cpu-prof-dir",
  "--cpu-prof-interval",
  "--cpu-prof-name",
  "--cron-period",
  "--cron-title",
  "--cwd",
  "--define",
  "--disable-warning",
  "--dns-result-order",
  "--drop",
  "--elide-lines",
  "--env-file",
  "--eval",
  "--extension-order",
  "--feature",
  "--fetch-preconnect",
  "--filter",
  "--heap-prof-dir",
  "--heap-prof-interval",
  "--heap-prof-name",
  "--import",
  "--inspect",
  "--inspect-brk",
  "--inspect-wait",
  "--install",
  "--jsx-factory",
  "--jsx-fragment",
  "--jsx-import-source",
  "--jsx-runtime",
  "--loader",
  "--main-fields",
  "--max-http-header-size",
  "--port",
  "--preload",
  "--print",
  "--redirect-warnings",
  "--require",
  "--shell",
  "--title",
  "--tsconfig-override",
  "--unhandled-rejections",
  "--user-agent",
  "--watch-kill-signal",
  "-F",
  "-c",
  "-d",
  "-e",
  "-l",
  "-p",
  "-r"
]);
var PYTHON_VALUE_OPTIONS = new Set(["-W", "-X", "--check-hash-based-pycs"]);
function interpreterCode(cmd, run) {
  const sources = [];
  let unread = false;
  const said = (where) => (text) => sources.push({ text, where });
  const fromFiles = (word, where) => {
    const read = readSqlFiles(word, cmd);
    for (const r of read)
      if (typeof r.content === "string")
        sources.push({ text: r.content, where, path: r.path });
    return read;
  };
  const named = () => {
    if (sources.length === 1 && sources[0].path !== undefined)
      sources[0].where = sources[0].path;
    return { sources, unread };
  };
  const stdinCode = () => {
    (cmd.stdinTexts ?? []).forEach(said("the code on stdin"));
    for (const f of cmd.stdinFiles ?? [])
      fromFiles(f, "the code on stdin");
    const piped = cmd.pos !== undefined ? cmd.script?.pipedInto.get(cmd.pos) ?? cmd.pipedInput : cmd.pipedInput;
    if (!piped)
      return;
    const flat = flattenInput(piped, cmd.script);
    flat.texts.forEach(said("the code piped in"));
    if (flat.over)
      unread = true;
    for (const f of flat.catFiles)
      fromFiles(f, "the code piped in");
  };
  const done = (extra = []) => {
    extra.forEach(said("the code on the command line"));
    return named();
  };
  const python = /^python|^pypy/.test(run.name);
  const valueOptions = python ? PYTHON_VALUE_OPTIONS : run.name === "bun" ? BUN_VALUE_OPTIONS : /^(?:node(?:js)?|tsx|ts-node(?:-esm)?)$/.test(run.name) ? NODE_VALUE_OPTIONS : null;
  const inline = /^python|^pypy/.test(run.name) ? ["-c"] : ["-e", "--eval", "-p", "--print", "-E"];
  let script;
  for (let i = 0;i < run.args.length; i++) {
    const a = run.args[i];
    if (inline.includes(a))
      return done(run.args[i + 1] !== undefined ? [run.args[i + 1]] : []);
    const glued = inline.map((o) => a.startsWith(o) && o.length === 2 && a.length > 2 ? a.slice(2) : null).find((v) => v !== null);
    if (glued)
      return done([glued]);
    if (run.name === "deno" && a === "eval")
      return done(run.args.slice(i + 1, i + 2));
    if (a === "-m") {
      unread = true;
      return done();
    }
    if (a === "-") {
      script = "-";
      break;
    }
    if (valueOptions?.has(a)) {
      i++;
      continue;
    }
    if (a.startsWith("-"))
      continue;
    if ((run.name === "deno" || run.name === "bun") && a === "run" && i === 0)
      continue;
    script = a;
    break;
  }
  if (script === undefined || script === "-")
    stdinCode();
  if (script !== undefined && script !== "-") {
    const written = writesTo(script, cmd);
    if (written === null)
      unread = true;
    else
      for (const input of written)
        flattenInput(input, cmd.script).texts.forEach(said("the code this line writes"));
    const read = fromFiles(script, "the script this line runs");
    if (read.some((r) => typeof r.content !== "string"))
      unread = true;
    if (!read.length && !written?.length)
      unread = true;
  }
  return named();
}
function lineStarts(code) {
  const starts = [0];
  for (let i = code.indexOf(`
`);i >= 0; i = code.indexOf(`
`, i + 1))
    starts.push(i + 1);
  return starts;
}
function codeLocation(sources, offset) {
  let start = 0;
  for (const s of sources) {
    const end = start + s.text.length;
    if (offset <= end)
      return { name: s.where, line: lineAt(lineStarts(s.text), offset - start) + 1 };
    start = end + 1;
  }
  return { name: "the code", line: 1 };
}
function lineAt(starts, offset) {
  let lo = 0;
  let hi = starts.length - 1;
  while (lo < hi) {
    const mid = lo + hi + 1 >> 1;
    if (starts[mid] <= offset)
      lo = mid;
    else
      hi = mid - 1;
  }
  return lo;
}
function sqlQuietSpans(body) {
  const spans = [];
  for (let i = 0;i < body.length; i++) {
    const c = body[i];
    let end = -1;
    if (c === "'" || c === '"') {
      end = body.indexOf(c, i + 1);
      end = end < 0 ? body.length : end + 1;
    } else if (c === "-" && body[i + 1] === "-") {
      end = body.indexOf(`
`, i);
      if (end < 0)
        end = body.length;
    } else if (c === "/" && body[i + 1] === "*") {
      end = body.indexOf("*/", i + 2);
      end = end < 0 ? body.length : end + 2;
    }
    if (end >= 0) {
      spans.push([i, end]);
      i = end - 1;
    }
  }
  return spans;
}
function inSpans(spans, at) {
  let lo = 0;
  let hi = spans.length - 1;
  while (lo <= hi) {
    const mid = lo + hi >> 1;
    if (spans[mid][1] <= at)
      lo = mid + 1;
    else if (spans[mid][0] > at)
      hi = mid - 1;
    else
      return true;
  }
  return false;
}
function statementLine(body, statement) {
  const preview = statement.replace(/^(?:\s+|--[^\n]*(?:\n|$)|\/\*[\s\S]*?\*\/)*/, "").slice(0, STATEMENT_PREVIEW_CHARS);
  const words = preview.split(/\s+/).filter(Boolean).slice(0, 6);
  if (!words.length)
    return null;
  const needle = new RegExp(words.map((w) => w.slice(0, 60).replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + (w.length > 60 ? "\\S*" : "")).join("\\s+"), "g");
  const quiet = sqlQuietSpans(body);
  for (const m of body.matchAll(needle))
    if (!inSpans(quiet, m.index))
      return lineAt(lineStarts(body), m.index);
  return null;
}
function placeText(place) {
  const name = place.name.length > 40 ? `${place.name.slice(0, 18)}\u2026${place.name.slice(-18)}` : place.name;
  return `near line ${place.line} of ${name}`;
}
function interpreterDbFix(name) {
  return `The guard reads SQL only from psql and snow sql, so ${name} code that writes to a database or sends data out of one takes a card wherever it connects, a scratch Postgres in this container included. For a scratch Postgres, run the SQL with ${SCRATCH_PG} psql <db> -c '<sql>': it runs without approval only when the helper finds its own scratch cluster running on the port it recorded (it checks before connecting, and refuses otherwise) and the SQL holds no backslash. For any other database, run it through psql or snow sql with the host or connection written out, so the guard can check where it goes.`;
}
function interpreterDbCardNote(name) {
  return `${name} code that reaches a database takes a card even against a scratch Postgres. ${SCRATCH_PG} psql <db> -c '<sql>' runs without one only against the helper's own running scratch cluster, which it checks first, and only for SQL with no backslash.`;
}
function interpreterDbReason(cmd) {
  return interpreterDbVerdict(cmd).reason;
}
var interpreterDbVerdicts = new WeakMap;
function interpreterDbVerdict(cmd) {
  let verdict = interpreterDbVerdicts.get(cmd);
  if (verdict === undefined) {
    verdict = readInterpreterDb(cmd);
    interpreterDbVerdicts.set(cmd, verdict);
  }
  return verdict;
}
var PARSE_ONLY_OPTIONS = new Map([
  ["node", new Set(["--check", "-c"])],
  ["nodejs", new Set(["--check", "-c"])],
  ["ruby", new Set(["-c", "-cw", "-wc"])]
]);
var PARSE_ONLY_UNDER_SAFE_WRAPPERS_RE = new RegExp(`${SAFE_WRAPPERS_PREFIX}(?:${[...PARSE_ONLY_OPTIONS.keys()].join("|")})\\s`);
var INTERPRETER_PRELOADS = ["NODE_OPTIONS", "RUBYOPT"];
var INTERPRETER_ENVIRONMENT_NAME = /^(?:PATH|EXECIGNORE|(?:LD|DYLD|NODE)_\w+|RUBY\w*)$/;
function parsesOnly(cmd) {
  const [option, ...operands] = cmd.args;
  if (!PARSE_ONLY_OPTIONS.get(cmd.name)?.has(option))
    return false;
  if (!operands.every((a) => a === "-" || /^[\w./@%+:,~][\w./@%+:,~ -]*$/.test(a)))
    return false;
  if (cmd.env?.length || !PARSE_ONLY_UNDER_SAFE_WRAPPERS_RE.test(cmd.raw))
    return false;
  if (INTERPRETER_PRELOADS.some((name) => process.env[name]))
    return false;
  if (!(process.env.PATH ?? "").split(":").every((entry) => entry.startsWith("/")))
    return false;
  return cmd.script !== undefined && stepEnvironmentProven(cmd.script.command, cmd, INTERPRETER_ENVIRONMENT_NAME, true);
}
function interpreterSql(cmd) {
  const run = interpreterOf(cmd);
  if (!run || parsesOnly(cmd))
    return null;
  const read = interpreterCode(cmd, run);
  const code = read.sources.map((s) => s.text).join(`
`);
  if (!importsDbDriver(run.name, code) && !launchesDbClient(code))
    return null;
  const outer = [...code.matchAll(CODE_LITERAL)];
  const literals = codeLiteralsAt(code).map((l) => ({ body: l.body, at: l.index }));
  const nested = outer.flatMap((m) => codeLiteralsAt(m[0].slice(1, -1)).map((l) => ({ body: l.body, at: m.index + 1 + l.index })));
  const all = [...literals, ...nested];
  const sql = [...all, ...all.flatMap((l) => clientCommandSql(l.body).map((body) => ({ body, at: l.at })))];
  for (const f of all.filter((l) => /^[\w./~-]+\.sql$/.test(l.body))) {
    const files = readSqlFiles(expandPath(f.body), cmd);
    for (const r of files)
      if (typeof r.content === "string")
        sql.push({ body: r.content, at: { name: files.length === 1 ? r.path : "the SQL file the code opens", line: 1 } });
  }
  return { run, read, code, sql };
}
function readInterpreterDb(cmd) {
  const none = { reason: null, placed: null };
  const found = interpreterSql(cmd);
  if (!found)
    return none;
  const { run, read, sql } = found;
  const how = `${run.name} code that reaches a database`;
  const fix = interpreterDbFix(run.name);
  for (const { body, at } of sql) {
    if (!SQL_STATEMENT_SHAPE.test(body))
      continue;
    const both = (statement, reason) => {
      let where;
      try {
        const place = typeof at === "number" ? codeLocation(read.sources, at) : at;
        const lines = statementLine(body, statement);
        where = lines === null ? "" : `, ${placeText({ ...place, line: place.line + lines })}`;
      } catch {
        where = "";
      }
      return { reason: reason(""), placed: reason(where) };
    };
    const egress = egressIn(body);
    if (egress && egress !== "unreadable")
      return both(egress.statement, (where) => `${SQL_EGRESS}: ${how} sends data out (${egress.pattern})${where} \u2014 ${egress.statement}. ${fix}`);
    const destructive = findDestructiveSqlStatement(body);
    if (destructive)
      return both(destructive.statement, (where) => `Destructive SQL in ${how} (${destructive.pattern})${where} \u2014 ${destructive.statement}. ${fix}`);
    const write = writeStatements(body)[0];
    if (write)
      return both(write.statement, (where) => `${how} runs ${SQL_WRITE} (${write.pattern})${where} \u2014 ${oneLine(write.statement).slice(0, STATEMENT_PREVIEW_CHARS)}. ${fix}`);
  }
  return none;
}
function placedReason(cmd, reason) {
  if (!/code that reaches a database/.test(reason))
    return reason;
  const verdict = interpreterDbVerdict(cmd);
  return verdict.reason === reason ? verdict.placed ?? reason : reason;
}
function clientCommandSql(literal) {
  if (!/^\s*(?:\S*\/)?(?:psql|snow)\b/.test(literal))
    return [];
  literal = literal.replace(/\\(["'\\])/g, "$1");
  const out = [];
  for (const m of literal.matchAll(/(?:^|\s)(?:-c|--command|-q|--query)(?:\s+|=)(?:"((?:[^"\\]|\\.)*)"|'([^']*)'|(\S+))/g)) {
    out.push(m[1] !== undefined ? m[1].replace(/\\(.)/g, "$1") : m[2] ?? m[3]);
  }
  return out;
}
var UNREAD_EXPANSION = "UNREADSHELLEXPANSIONQXZ";
var SQL_WRITE_VERBS = new Set([
  "INSERT",
  "UPDATE",
  "DELETE",
  "MERGE",
  "UPSERT",
  "CREATE",
  "ALTER",
  "DROP",
  "TRUNCATE",
  "GRANT",
  "REVOKE",
  "COPY",
  "CALL",
  "EXECUTE",
  "PUT",
  "REMOVE",
  "RM",
  "UNDROP",
  "COMMENT",
  "REFRESH",
  "VACUUM",
  "REINDEX",
  "CLUSTER",
  "IMPORT",
  "LOAD",
  "REASSIGN",
  "SECURITY"
]);
var SQL_WRITE_PREFILTER = new RegExp(String.raw`\b(?:${[...SQL_WRITE_VERBS, "INTO", "DO", "ANALYZE", "ANALYSE", "PREPARED", "TASK_DEPENDENTS_ENABLE"].join("|")})\b`, "i");
var SQL_WRITE = "SQL that writes, on a target not proven dev";
var SQL_EGRESS = "Data leaving the account";
function topLevelOf(skeleton) {
  let depth = 0;
  let out = "";
  for (const c of skeleton) {
    if (c === "(")
      depth++;
    out += depth > 0 ? " " : c;
    if (c === ")" && depth > 0)
      depth--;
  }
  return out;
}
function writeLabel(s, plpgsql) {
  const verb = /^([A-Za-z]+)\b/.exec(s)?.[1].toUpperCase();
  if (!verb)
    return null;
  if (verb === "EXPLAIN") {
    const options = /^EXPLAIN\s*\(([^)]*)\)/i.exec(s)?.[1];
    const analyzes = options !== undefined ? /\bANALY[SZ]E\b(?!\s*(?:FALSE|OFF|0)\b)/i.test(options) : /^EXPLAIN\s+(?:VERBOSE\s+)?ANALY[SZ]E\b/i.test(s);
    if (!analyzes)
      return null;
    const rest = s.replace(/^EXPLAIN\s*(?:\([^)]*\)\s*|(?:ANALY[SZ]E|VERBOSE)\s+)*/i, "");
    for (const { body, isCTE } of decomposeSqlSegment(rest)) {
      const inner = writeLabel(body, plpgsql);
      if (inner)
        return `EXPLAIN ANALYZE ${isCTE ? "CTE-wrapped " : ""}${inner}`;
    }
    return null;
  }
  if (/\bSYSTEM\$TASK_DEPENDENTS_ENABLE\s*\(/i.test(s))
    return "SYSTEM$TASK_DEPENDENTS_ENABLE";
  if (verb === "COMMIT" && /^COMMIT\s+PREPARED\b/i.test(s))
    return "COMMIT PREPARED";
  if (verb === "SELECT")
    return !plpgsql && /\bINTO\s+(?!:|OUTFILE\b|DUMPFILE\b)\S/i.test(topLevelOf(s)) ? "SELECT INTO" : null;
  if (!SQL_WRITE_VERBS.has(verb))
    return null;
  if (verb === "EXECUTE" && (plpgsql || /^EXECUTE\s+IMMEDIATE\b/i.test(s)))
    return null;
  if (verb === "COPY" && /\bTO\s+STDOUT\b/i.test(s))
    return null;
  if (verb === "COPY" && COPY_VALIDATION_ONLY.test(topLevelOf(s)))
    return null;
  if (verb === "ALTER" && /^ALTER\s+SESSION\b/i.test(s))
    return null;
  if (verb === "CREATE" && /^CREATE\s+(?:OR\s+REPLACE\s+)?(?:(?:LOCAL|GLOBAL)\s+)?TEMP(?:ORARY)?\s/i.test(s))
    return null;
  if (verb === "CREATE" || verb === "ALTER" || verb === "DROP" || verb === "UNDROP") {
    const kind = new RegExp(String.raw`^${verb}\s+(?:OR\s+REPLACE\s+)?((?:(?:SECURE|TRANSIENT|EXTERNAL|MATERIALIZED|DYNAMIC|ICEBERG|HYBRID|UNIQUE|RECURSIVE|UNLOGGED|DATABASE)\s+)*[A-Za-z]+)`, "i").exec(s)?.[1];
    return kind ? `${verb} ${kind.toUpperCase().replace(/\s+/g, " ")}` : verb;
  }
  return verb;
}
function checkWriteBody(body, isCTE, plpgsql) {
  const whole = body.trim();
  let trimmed = whole;
  let scripted = false;
  for (let i = 0;i < BLOCK_LEAD_MAX_STRIPS && BLOCK_LEAD.test(trimmed); i++) {
    trimmed = trimmed.replace(BLOCK_LEAD, "").trim();
    scripted = true;
  }
  const found = writeLabel(trimmed, plpgsql);
  if (found || !scripted)
    return found && (isCTE ? `CTE-wrapped ${found}` : found);
  let candidates = 0;
  for (const m of whole.matchAll(SCRIPT_BOUNDARY)) {
    if (++candidates > SCRIPT_CANDIDATES_MAX)
      return TOO_COMPLEX;
    BOUNDARY_LEAD.lastIndex = m.index + m[0].length;
    BOUNDARY_LEAD.exec(whole);
    const at = BOUNDARY_LEAD.lastIndex;
    BOUNDARY_WORD.lastIndex = at;
    const word = BOUNDARY_WORD.exec(whole);
    if (!word || word[2] || !SQL_WRITE_VERBS.has(word[1].toUpperCase()))
      continue;
    const inner = writeLabel(whole.slice(at), plpgsql);
    if (inner)
      return inner;
  }
  return null;
}
function writeStatements(sql, depth = 0, outerParsed = true, plpgsql = false) {
  if (!SQL_WRITE_PREFILTER.test(sql))
    return [];
  if (depth === 0 && outerParsed && !plpgsql)
    return memoized(writeMemo, sql, () => writeStatements(sql, -1));
  depth = Math.max(depth, 0);
  if (depth > SQL_RECURSION_LIMIT) {
    const text = sql.trim();
    return [{ pattern: UNREADABLE_EXECUTE_IMMEDIATE, statement: text, text, skeleton: stripSqlLiteralsAndComments(text), parsed: false }];
  }
  const found = [];
  for (const backslash of sql.includes("\\") ? [false, true] : [false]) {
    const lexed = sqlSkeleton(sql, backslash);
    for (const { segment, original, text, skeleton, parsed } of sqlStatements(sql, outerParsed, lexed)) {
      for (const { body, isCTE } of decomposeSqlSegment(segment)) {
        const label = checkWriteBody(body, isCTE, plpgsql);
        if (label) {
          found.push({ pattern: label, statement: original, text, skeleton, parsed });
          break;
        }
      }
    }
    const dynamic = findExecuteImmediateLiterals(sql, lexed.skeleton, { plpgsql, backslash });
    for (const { start, end, label } of dynamic.unreadable) {
      const text = sql.slice(start, end).trimEnd();
      found.push({ pattern: label, statement: text.trim(), text, skeleton: lexed.skeleton.slice(start, start + text.length), parsed: false });
    }
    for (const literal of dynamic.literals)
      found.push(...writeStatements(literal.body, depth + 1, outerParsed && lexed.openAt < 0, literal.plpgsql));
    if (found.length)
      break;
  }
  return found;
}
var COPY_VALIDATION_ONLY = /\bVALIDATION_MODE\s*=\s*(?:RETURN_(?:\d+_ROWS|ERRORS|ALL_ERRORS|ROWS)\b|'[^']*')/i;
var SQL_EGRESS_PATTERNS = [
  { rx: /\bCOPY\s+(?:FILES\s+)?INTO\s+(?:@|')/i, label: "COPY INTO a stage or external location" },
  { rx: /\b(?:CREATE|ALTER)\s+(?:OR\s+REPLACE\s+)?SHARE\b/i, label: "a share" },
  { rx: /\bGRANT\b[\s\S]*\bTO\s+SHARE\b/i, label: "a grant to a share" },
  { rx: /\b(?:CREATE|ALTER)\s+(?:OR\s+REPLACE\s+)?MANAGED\s+ACCOUNT\b/i, label: "a reader account" },
  { rx: /\b(?:CREATE|ALTER)\s+(?:OR\s+REPLACE\s+)?(?:REPLICATION|FAILOVER)\s+GROUP\b|\bENABLE\s+(?:REPLICATION|FAILOVER)\s+TO\s+ACCOUNTS?\b/i, label: "replication to another account" },
  { rx: /\b(?:CREATE|ALTER)\s+(?:OR\s+REPLACE\s+)?(?:(?:ORGANIZATION|EXTERNAL)\s+)?LISTING\b/i, label: "a listing" },
  { rx: /\bSYSTEM\$SEND_(?:EMAIL|SNOWFLAKE_NOTIFICATION)\b/i, label: "an email or notification" },
  { rx: /\b(?:lo_export|pg_file_write)\s*\(/i, label: "a file written on the database server" },
  { rx: /\bdblink\w*\s*\(/i, label: "dblink to another server" },
  { rx: /\bCREATE\s+(?:SUBSCRIPTION|PUBLICATION|(?:FOREIGN\s+)?SERVER)\b|\b(?:CREATE|ALTER)\s+USER\s+MAPPING\b/i, label: "replication or a foreign server" },
  { rx: /\bALTER\s+PUBLICATION\b[\s\S]*\bADD\s+TABLES?\b/i, label: "a table added to a publication" },
  {
    rx: /\bALTER\s+PUBLICATION\b[\s\S]*\bSET\s+TABLES?\b/i,
    label: "a publication's table list replaced",
    title: "Replace a {dialect} publication's table list",
    effect: "Replaces the tables the publication sends to its subscribers, which can add tables or remove them",
    loss: "rows already sent to subscribers stay sent",
    undo: "set the list back; rows already sent stay sent."
  },
  {
    rx: /\bALTER\s+PUBLICATION\b[\s\S]*\bSET\s*\(/i,
    label: "a change to a publication's settings",
    title: "Change a {dialect} publication's settings",
    effect: "Changes which future operations the publication sends to its subscribers",
    loss: "setting the publication back reverses it for operations from then on",
    undo: "set the publication back with ALTER PUBLICATION \u2026 SET (\u2026); operations sent before then stay sent."
  },
  { rx: /\bALTER\s+PUBLICATION\b[\s\S]*\b(?:ADD|SET)\b/i, label: "a change to a publication" },
  { rx: /\bCREATE\s+(?:OR\s+REPLACE\s+)?ICEBERG\s+TABLE\b[\s\S]*\bEXTERNAL_VOLUME\b/i, label: "an Iceberg table on an external volume" }
];
var SQL_EGRESS_LEADS = [
  { rx: /^GET\s+(?:@|')/i, label: "GET from a stage" },
  { rx: /^COPY\b(?![\s\S]*\bTO\s+STDOUT\b)[\s\S]*?\bTO\s+(?:PROGRAM\b|E?')/i, label: "COPY \u2026 TO a server file or program" }
];
var SQL_SCAN_MEMO_MAX = 64;
var egressMemo = new Map;
var writeMemo = new Map;
function memoized(memo, key, compute) {
  if (memo.has(key))
    return memo.get(key);
  const value = compute();
  if (memo.size >= SQL_SCAN_MEMO_MAX)
    memo.delete(memo.keys().next().value);
  memo.set(key, value);
  return value;
}
function egressIn(sql, depth = 0, plpgsql = false) {
  if (depth === 0 && !plpgsql)
    return memoized(egressMemo, sql, () => egressIn(sql, -1));
  if (depth > SQL_RECURSION_LIMIT)
    return "unreadable";
  depth = Math.max(depth, 0);
  for (const backslash of sql.includes("\\") ? [false, true] : [false]) {
    const lexed = sqlSkeleton(sql, backslash);
    for (const { text, skeleton } of sqlStatements(sql, true, lexed)) {
      if (/^\s*COPY\b/i.test(skeleton) && COPY_VALIDATION_ONLY.test(topLevelOf(skeleton)))
        continue;
      const hit = SQL_EGRESS_PATTERNS.find((p) => p.rx.test(skeleton)) ?? SQL_EGRESS_LEADS.find((p) => p.rx.test(skeleton));
      if (hit)
        return { pattern: hit.label, statement: oneLine(text).slice(0, STATEMENT_PREVIEW_CHARS) };
    }
    const dynamic = findExecuteImmediateLiterals(sql, lexed.skeleton, { plpgsql, backslash });
    if (dynamic.unreadable.length)
      return "unreadable";
    for (const literal of dynamic.literals) {
      const inner = egressIn(literal.body, depth + 1, literal.plpgsql);
      if (inner)
        return inner;
    }
  }
  return null;
}
function sqlReadings(cmd, texts) {
  const out = [];
  for (const text of texts) {
    for (const statements of cmd.name === "psql" ? psqlStatementTexts(text) : cmd.name === "snow" ? [snowTempTablesAsSelect(text)] : [text]) {
      if (cmd.name !== "snow") {
        out.push({ text: statements, exact: true });
        continue;
      }
      const lexed = snowLexed(statements);
      out.push(lexed.exact ? { text: lexed.text, exact: true } : { text: statements, exact: false });
    }
  }
  return out;
}
function renderPsqlArgs(args) {
  let i = 0;
  for (;i < args.length && args[i].startsWith("-") && args[i] !== "-"; i++) {
    const a = args[i];
    const at = a.startsWith("--") ? a.indexOf("=") : -1;
    const flag = a.startsWith("--") ? at < 0 ? a : a.slice(0, at) : RENDER_SHORT.get(a[1]);
    const arity = flag && Object.hasOwn(RENDER_GLOBAL, flag) ? RENDER_GLOBAL[flag] : undefined;
    if (!arity)
      return null;
    if (arity === "value" && (a.startsWith("--") ? at < 0 : a.length === 2))
      i++;
  }
  return args[i] === "psql" ? args.slice(i) : null;
}
function renderPsqlTexts(cmd) {
  const words = cmd.name === "render" ? renderPsqlArgs(cmd.args) : null;
  return words && psqlCommandTexts(words);
}
function psqlCommandTexts(args) {
  return optionValuesAt("psql", args, ["-c", "--command"]).map((v) => args[v.at].slice(v.skip));
}
var sqlEgresses = new WeakMap;
function sqlEgressOf(cmd) {
  if (sqlEgresses.has(cmd))
    return sqlEgresses.get(cmd);
  const found = (() => {
    const render = renderPsqlTexts(cmd);
    const dialect = cmd.name === "psql" || render ? "PostgreSQL" : cmd.name === "snow" && cmd.args[0] === "sql" ? "Snowflake" : null;
    if (!dialect)
      return null;
    let texts = render;
    let hidden = false;
    if (!texts) {
      const input = sqlInputFor(cmd);
      if (input.unreadable)
        hidden = true;
      const filled = [];
      if (cmd.name === "snow") {
        const templating = snowTemplating(cmd);
        if (templating.some((t) => t === "JINJA" || t === "ALL"))
          hidden = true;
        const read = (t) => t.replace(/&(?!\{)/g, " ");
        if (input.texts.some((t) => unfilledSnowTemplate(t, cmd, read)))
          hidden = true;
        if (input.texts.some((t) => /!(?:source|load)\s+\w+:\/\//i.test(t)))
          hidden = true;
        filled.push(...cmd.args.flatMap((a, i) => /^(?:-D|--variable|--env)$/.test(cmd.args[i - 1] ?? "") && a.includes("=") ? [a.slice(a.indexOf("=") + 1)] : []));
      }
      texts = [...input.texts, ...filled];
    }
    let unreadable = hidden || !render && unreadSqlExpansion(cmd) !== null;
    if (cmd.name === "psql")
      texts = [...texts, ...psqlVariableValues(cmd, texts)];
    for (const { text, exact } of sqlReadings(cmd, texts)) {
      const hit = egressIn(text);
      if (hit === "unreadable")
        unreadable = true;
      else if (hit)
        return { definite: true, reason: `${SQL_EGRESS}: ${dialect} SQL ${egressRule(hit.pattern)?.effect?.replace(/^\w/, (c) => c.toLowerCase()) ?? "sends data out"} (${hit.pattern}) \u2014 ${hit.statement}` };
      const loose = exact ? undefined : SQL_EGRESS_PATTERNS.find((p) => p.rx.test(text));
      if (loose)
        return { definite: true, reason: `${SQL_EGRESS}: ${dialect} SQL may send data out (${loose.label}) \u2014 ${oneLine(text).slice(0, STATEMENT_PREVIEW_CHARS)}` };
    }
    return unreadable ? { definite: false } : null;
  })();
  sqlEgresses.set(cmd, found);
  return found;
}
function unreadSqlReason(dialect, unread) {
  return `${dialect} ${SQL_WRITE}: its SQL comes from ${unread}, which the guard can't read before the line runs, so it can't rule out a write.`;
}
var READ_LEAD = /^(?:\(\s*)*(?:SELECT|SHOW|DESCRIBE|DESC|LIST|LS|USE|SET|VALUES|TABLE)(?=[\s(*])/i;
var LEAD_SETTING = "(?:statement_timeout|lock_timeout|idle_in_transaction_session_timeout|timezone|search_path|work_mem|application_name|client_min_messages|datestyle|extra_float_digits)";
var LEAD_VALUE = String.raw`(?:[A-Za-z_][\w.]*|-?\d+(?:\.\d+)?|'[^'\\]*')`;
var LEAD_STATEMENT = new RegExp(String.raw`^(?:(?:BEGIN|START\s+TRANSACTION)(?:\s+(?:TRANSACTION|WORK))?(?:(?:\s*,\s*|\s+)(?:READ\s+ONLY|ISOLATION\s+LEVEL\s+(?:SERIALIZABLE|REPEATABLE\s+READ|READ\s+COMMITTED|READ\s+UNCOMMITTED)))*` + String.raw`|SET\s+TRANSACTION\s+READ\s+ONLY|SET\s+default_transaction_read_only(?:\s*=\s*|\s+TO\s+)(?:on|true|'on'|'true')` + String.raw`|SET\s+TIME\s+ZONE\s+${LEAD_VALUE}|SET\s+${LEAD_SETTING}(?:\s*=\s*|\s+TO\s+)${LEAD_VALUE}(?:\s*,\s*${LEAD_VALUE})*)$`, "i");
function startsUnread(cmd, sql) {
  const last = sql.lastIndexOf(UNREAD_EXPANSION);
  if (last < 0)
    return false;
  const before = sql.slice(0, last);
  const leads = before.split(";");
  const own = leads.pop();
  return !READ_LEAD.test(own.trimStart()) || leads.some((s) => !LEAD_STATEMENT.test(s.trim()) || s.includes(UNREAD_EXPANSION)) || /--|\/\*|\\|(?:^|\n)[^\S\n]*!/.test(before) || cmd.name === "snow" && before.includes("//");
}
function unreadSqlExpansion(cmd, begins = true, optionsOnly = false) {
  if (cmd.name !== "psql" && !(cmd.name === "snow" && cmd.args[0] === "sql"))
    return null;
  const script = cmd.script;
  if (!script || cmd.pos === undefined)
    return null;
  script.view ??= viewShell(script.command);
  return unreadSqlWord(cmd, script, script.view, false, optionsOnly) ?? (begins ? unreadSqlWord(cmd, script, script.view, true, optionsOnly) : null);
}
function unreadSqlWord(cmd, script, view, begins, optionsOnly) {
  const plainly = (word, pos) => {
    const whole = /^"?\$(?:[A-Za-z_]\w*|\{[A-Za-z_]\w*\})"?$/.test(word.trim());
    const unresolved = evalWord(whole && !word.trim().startsWith('"') ? `"${word.trim()}"` : word, view, pos).unresolved;
    const built = unresolved.find((u) => u.startsWith("$(") || u.startsWith("`"));
    return built ?? (whole && unresolved.length ? unresolved[0] : null);
  };
  const fed = (w) => {
    const [start, end] = w.span ?? [0, 0];
    return /<<<[ \t]*$/.test(script.command.slice(0, start)) ? script.command.slice(start, end) : w.word;
  };
  const pieces = [];
  const options = new Set;
  const piece = (word, pos) => {
    const read = evalWord(word, view, pos, false, true, UNREAD_EXPANSION);
    pieces.push(read);
    return read.value;
  };
  const textOptions = SQL_TEXT_OPTIONS[cmd.name];
  const words = view.commandAt(cmd.pos)?.argTexts;
  if (words && words.length >= cmd.args.length) {
    const own = words.slice(words.length - cmd.args.length);
    for (const { at, skip } of optionValuesAt(cmd.name, cmd.args, textOptions)) {
      const [word, before] = [own[at], cmd.args[at].slice(0, skip)];
      if (!begins && !optionsOnly && !(skip ? textOptions.includes(before.slice(0, -1)) : textOptions.includes(cmd.args[at - 1])))
        continue;
      const quote = /^["']?/.exec(word)[0];
      const value = word.startsWith(quote + before) ? quote + word.slice(quote.length + skip) : word;
      const found = plainly(value, cmd.pos);
      if (found)
        return found;
      if (begins)
        options.add(piece(value, cmd.pos));
    }
  }
  const fromOptions = pieces.length;
  if (optionsOnly) {
    const unresolved = pieces.flatMap((p) => p.unresolved);
    return unresolved.length && [...options].some((v) => startsUnread(cmd, v)) ? unresolved[0] : null;
  }
  const doubtful = (w) => /`|\$\{[^}]*["'{]/.test(w.plain);
  const stdin = (w, pos) => {
    if (!begins)
      return plainly(w.word, pos);
    const read = evalWord(fed(w), view, pos, false, true, UNREAD_EXPANSION);
    if (read.unresolved.length && doubtful(w))
      return read.unresolved[0];
    pieces.push(read);
    return null;
  };
  for (const w of cmd.stdinExpanded ?? []) {
    const found = stdin(w, cmd.pos);
    if (found)
      return found;
  }
  const readsStdin = cmd.name === "psql" ? !cmd.args.some((a, i) => /^(?:-[A-Za-z]*[cf]|--command|--file)(?:=|$)/.test(a) && !(/^(?:-f|--file)$/.test(a) && cmd.args[i + 1] === "-")) : snowReadsStdin(cmd.args.slice(1));
  const printed = [];
  const stack = [script.pipedInto.get(cmd.pos) ?? cmd.pipedInput].filter((p) => !!p);
  const seen = new Set;
  while (stack.length && seen.size < PIPE_NESTING_MAX) {
    const node = stack.pop();
    if (seen.has(node))
      continue;
    seen.add(node);
    if (readsStdin && node.opaque?.length)
      return `the output of ${node.opaque[0]}`;
    for (const emitter of node.emitters ?? []) {
      const texts = emitter.pos === undefined ? undefined : view.commandAt(emitter.pos)?.argTexts;
      const words = texts?.slice(texts.length - emitter.args.length) ?? [];
      if (!begins) {
        for (const t of words) {
          const found = plainly(t, emitter.pos);
          if (found)
            return found;
        }
        continue;
      }
      if (emitter.name === "echo" || emitter.name === "printf") {
        const read = words.map((t) => evalWord(t, view, emitter.pos, false, true, UNREAD_EXPANSION));
        const args = read.map((r) => r.value);
        const from = args.findIndex((a) => !(emitter.name === "echo" ? /^-[neE]+$/ : /^--$/).test(a));
        const operands = from < 0 ? [] : args.slice(from);
        const text = operands.join(" ");
        pieces.push({ value: "", unresolved: read.flatMap((r) => r.unresolved) });
        printed.push(emitter.name === "echo" ? [text, renderEscapes(text)] : [renderPrintf(operands)]);
      }
      for (const w of emitter.stdinExpanded ?? []) {
        const found = emitter.pos === undefined ? null : stdin(w, emitter.pos);
        if (found)
          return found;
      }
    }
    stack.push(...node.from ?? [], ...node.textFrom ?? []);
  }
  const unresolved = pieces.flatMap((p) => p.unresolved);
  if (!unresolved.length)
    return null;
  const stdinTexts = [...new Set(pieces.slice(fromOptions).map((p) => p.value).filter(Boolean))];
  const readings = [...[...options].map((v) => [v]), ...printed.length ? printed.flatMap((variants) => variants.map((v) => [...stdinTexts, v])) : [stdinTexts]];
  return readings.some((texts) => texts.length && startsUnread(cmd, texts.join(`;
`))) ? unresolved[0] : null;
}
function unreadOptionSql(cmd, reason) {
  const dialect = cmd.name === "psql" ? "PostgreSQL" : "Snowflake";
  const early = unreadSqlExpansion(cmd, false, true);
  if (early !== null && reason === unreadSqlReason(dialect, early))
    return true;
  const unread = unreadSqlExpansion(cmd);
  return unread !== null && reason === unreadSqlReason(cmd.name === "psql" ? "PostgreSQL" : "Snowflake", unread) && unreadSqlExpansion(cmd, true, true) !== null;
}
function psqlVariableValues(cmd, texts) {
  const values = psqlArgAssignments(cmd.args).map((v) => v.slice(v.indexOf("=") + 1)).filter(Boolean);
  for (const t of texts)
    for (const m of t.matchAll(/\\set[ \t]+\S+[ \t]+([^\n]*)/g))
      values.push(m[1].replace(/^(['"])([\s\S]*)\1$/, "$2"));
  return values;
}
function psqlMetaWrite(text) {
  const skeleton = metaSkeleton(text).split(`
`);
  for (const [i, line] of text.split(`
`).entries()) {
    if (!skeleton[i]?.includes("\\"))
      continue;
    if (/\\gexec\b/.test(line))
      return { pattern: "\\gexec", statement: oneLine(line).slice(0, STATEMENT_PREVIEW_CHARS) };
    const lo = /\\(lo_import|lo_unlink)\b/i.exec(line);
    if (lo)
      return { pattern: `\\${lo[1].toLowerCase()}`, statement: oneLine(line).slice(0, STATEMENT_PREVIEW_CHARS) };
    const copy = /^\s*\\copy\s+([\s\S]*)$/i.exec(line);
    if (!copy)
      continue;
    let rest = copy[1];
    if (rest.startsWith("(")) {
      let depth = 0;
      let i = 0;
      for (;i < rest.length; i++) {
        if (rest[i] === "(")
          depth++;
        else if (rest[i] === ")" && --depth === 0)
          break;
      }
      rest = rest.slice(i + 1);
    } else {
      rest = rest.replace(/^(?:"(?:[^"]|"")*"|[^\s(."]+)(?:\.(?:"(?:[^"]|"")*"|[^\s(."]+))*\s*(?:\([^)]*\))?/, "");
    }
    if (/^\s*from\b/i.test(rest))
      return { pattern: "\\copy FROM", statement: oneLine(line).slice(0, STATEMENT_PREVIEW_CHARS) };
  }
  return null;
}
function firstSqlWrite(cmd, texts) {
  if (cmd.name === "psql")
    texts = [...texts, ...psqlVariableValues(cmd, texts)];
  if (cmd.name === "psql") {
    for (const text of texts) {
      const meta = psqlMetaWrite(text);
      if (meta)
        return meta;
    }
  }
  for (const { text, exact } of sqlReadings(cmd, texts)) {
    const st = writeStatements(text)[0];
    if (st)
      return { pattern: st.pattern, statement: oneLine(st.statement).slice(0, STATEMENT_PREVIEW_CHARS) };
    if (!exact) {
      const loose = text.replace(/'(?:[^'\\]|\\[\s\S]|'')*'|"(?:[^"]|"")*"|--[^\n]*|\/\/[^\n]*|\/\*[\s\S]*?\*\//g, (m) => " ".repeat(m.length));
      for (const segment of loose.split(";")) {
        for (const { body, isCTE } of decomposeSqlSegment(segment)) {
          const label = checkWriteBody(body, isCTE, false);
          if (label)
            return { pattern: label, statement: oneLine(segment).slice(0, STATEMENT_PREVIEW_CHARS) };
        }
      }
    }
  }
  return null;
}
var SNOW_COPY_VALUE_OPTIONS = new Set([
  "--parallel",
  "--connection",
  "-c",
  "--environment",
  "--host",
  "--port",
  "--protocol",
  "--account",
  "--accountname",
  "--user",
  "--username",
  "--password",
  "--authenticator",
  "--workload-identity-provider",
  "--private-key-file",
  "--private-key-path",
  "--token",
  "--token-file-path",
  "--database",
  "--dbname",
  "--schema",
  "--schemaname",
  "--role",
  "--rolename",
  "--warehouse",
  "--mfa-passcode",
  "--diag-log-path",
  "--diag-allowlist-path",
  "--oauth-client-id",
  "--oauth-client-secret",
  "--oauth-authorization-url",
  "--oauth-token-request-url",
  "--oauth-redirect-uri",
  "--oauth-scope",
  "--secondary-roles",
  "--format",
  "--decimal-precision"
]);
var SNOW_COPY_BARE_OPTIONS = new Set([
  "--overwrite",
  "--no-overwrite",
  "--recursive",
  "--no-recursive",
  "--auto-compress",
  "--no-auto-compress",
  "--refresh",
  "--no-refresh",
  "--temporary-connection",
  "-x",
  "--enable-diag",
  "--oauth-disable-pkce",
  "--oauth-enable-refresh-tokens",
  "--oauth-enable-single-use-refresh-tokens",
  "--client-store-temporary-credential",
  "--server-session-keep-alive",
  "--verbose",
  "-v",
  "--debug",
  "--silent",
  "--enhanced-exit-codes"
]);
function snowCopyOperands(args) {
  const operands = [];
  for (let i = 0;i < args.length; i++) {
    const a = args[i];
    if (a === "--") {
      operands.push(...args.slice(i + 1));
      break;
    }
    if (!a.startsWith("-") || a === "-") {
      operands.push(a);
      continue;
    }
    const name = a.startsWith("--") ? a.split("=")[0] : a.slice(0, 2);
    if (SNOW_COPY_BARE_OPTIONS.has(name) && name === a)
      continue;
    if (!SNOW_COPY_VALUE_OPTIONS.has(name))
      return null;
    if (name === a)
      i++;
  }
  return operands;
}
function snowCommandReason(args) {
  const [group, sub] = args;
  const onStage = (p) => !!p && /^(?:@|snow:\/\/)/.test(p);
  if ((group === "stage" || group === "git") && sub === "copy") {
    const operands = snowCopyOperands(args.slice(2));
    if (!operands || operands.length !== 2)
      return `snow ${group} copy takes options the guard doesn't read, so which way it copies can't be told: ${SQL_WRITE}.`;
    const [from, to] = operands;
    if (onStage(to))
      return `snow ${group} copy writes to a stage: ${SQL_WRITE}.`;
    if (onStage(from))
      return `${SQL_EGRESS}: snow ${group} copy downloads stage files out of the account.`;
    return null;
  }
  if ((group === "stage" || group === "git") && sub === "execute")
    return `snow ${group} execute runs SQL files from a stage, which the guard can't read: ${SQL_WRITE}.`;
  if (group === "stage" && ["create", "drop", "remove"].includes(sub) || group === "git" && ["setup", "drop", "fetch"].includes(sub) || group === "object" && ["create", "drop"].includes(sub)) {
    return `snow ${group} ${sub} changes a Snowflake object: ${SQL_WRITE}.`;
  }
  return null;
}
function writeTarget(statement) {
  const s = oneLine(statement.slice(0, STATEMENT_MAX_CHARS));
  const name = SNOW_OBJECT_NAME;
  const kinds = String.raw`((?:(?:SECURE|TRANSIENT|EXTERNAL|MATERIALIZED|DYNAMIC|ICEBERG|HYBRID|RECURSIVE)\s+)*(?:FILE\s+FORMAT|\w+))`;
  const end = String.raw`(?:\s|\(|$)`;
  const m = s.match(new RegExp(String.raw`^INSERT\s+(?:OVERWRITE\s+)?INTO()\s+${name}${end}`, "i")) ?? s.match(new RegExp(String.raw`^UPDATE()\s+(?:ONLY\s+)?${name}\s`, "i")) ?? s.match(new RegExp(String.raw`^COPY\s+INTO()\s+${name}${end}`, "i")) ?? s.match(new RegExp(String.raw`^CREATE\s+(?:OR\s+REPLACE\s+)?${kinds}\s+(?:IF\s+NOT\s+EXISTS\s+)?${name}${end}`, "i")) ?? s.match(new RegExp(String.raw`^(?:ALTER|DROP|UNDROP)\s+${kinds}\s+(?:IF\s+EXISTS\s+)?${name}${end}`, "i")) ?? s.match(new RegExp(String.raw`^COMMENT\s+(?:IF\s+EXISTS\s+)?ON\s+${kinds}\s+${name}\s+IS\b`, "i"));
  if (!m)
    return null;
  const parts = snowObjectParts(m[2]);
  if (!parts)
    return null;
  const kind = (m[1] || "table").toLowerCase().replace(/\s+/g, " ").replace(/^(?:(?:secure|transient|external|materialized|dynamic|iceberg|hybrid|recursive) )+/, "");
  return { kind, parts };
}
function snowObjectParts(name) {
  const parts = name.match(/"(?:[^"]|"")+"|[^.]+/g)?.map(snowflakeIdentifier) ?? [];
  if (parts.some((p) => p === null))
    return null;
  return parts;
}
function inDevDatabase(target, allowed) {
  const needed = target.kind === "schema" ? 2 : target.kind === "database" ? 0 : 3;
  return needed !== 0 && target.parts.length === needed && allowed.has(target.parts[0]);
}
var SNOW_SECOND_NAME = new RegExp(String.raw`^${SNOW_OBJECT_NAME}(?=\s|$)`);
var STREAM_SOURCE = /\s(?:ON\s+(?:(?:(?:EXTERNAL|DYNAMIC|ICEBERG|EVENT)\s+)?TABLE|VIEW|STAGE)|CLONE)\s+/i;
var ALTER_DESTINATION = /\b(?:SWAP\s+WITH|RENAME\s+TO)\b\s*/i;
function devStatementTargets(st, target, allowed) {
  if (!inDevDatabase(target, allowed))
    return false;
  const stream = target.kind === "stream" && /^CREATE\b/i.test(st.skeleton);
  const clause = stream ? STREAM_SOURCE.exec(st.skeleton) : /^ALTER\b/i.test(st.skeleton) && ALTER_DESTINATION.exec(st.skeleton);
  if (!clause)
    return !stream;
  const rest = st.text.slice(clause.index + clause[0].length);
  const name = SNOW_SECOND_NAME.exec(rest)?.[1];
  if (!name || !stream && name.length !== rest.length)
    return false;
  const parts = snowObjectParts(name);
  return parts !== null && inDevDatabase({ kind: target.kind, parts }, allowed);
}
var DBT_WRITE_SUBCOMMANDS = new Set(["run", "build", "seed", "snapshot", "clone", "retry", "run-operation"]);
var DBT_GLOBAL_VALUE_FLAGS = new Set([
  "--defer-state",
  "--deprecated-favor-state",
  "--deprecated-state",
  "--indirect-selection",
  "--log-file-max-bytes",
  "--log-format",
  "--log-format-file",
  "--log-level",
  "--log-level-file",
  "--log-path",
  "--partial-parse-file-path",
  "--printer-width",
  "--profile",
  "--record-timing-info",
  "-r",
  "--state",
  "--target",
  "-t",
  "--warn-error-options",
  "--profiles-dir",
  "--project-dir",
  "--target-path"
]);
var DBT_GLOBAL_BARE_FLAGS = new Set(["-d", "-x", "-q", "-V", "-v", "--version", "--warn-error", ...[
  "cache-selected-only",
  "debug",
  "defer",
  "fail-fast",
  "favor-state",
  "log-cache-events",
  "macro-debugging",
  "partial-parse",
  "partial-parse-file-diff",
  "populate-cache",
  "print",
  "quiet",
  "send-anonymous-usage-stats",
  "single-threaded",
  "show-all-deprecations",
  "static-parser",
  "use-colors",
  "use-colors-file",
  "use-experimental-parser",
  "version-check",
  "write-json",
  "use-fast-test-edges",
  "upload-to-artifacts-ingest-api",
  "show-resource-report"
].flatMap((f) => [`--${f}`, `--no-${f}`]), "--deprecated-print", "--deprecated-no-print"]);
var DBT_WRITE = "writes to its dbt target, which is not proven dev";
function dbtSubcommand(args) {
  for (let i = 0;i < args.length; i++) {
    const a = args[i];
    if (!a.startsWith("-"))
      return a;
    const name = a.split("=")[0];
    if (DBT_GLOBAL_BARE_FLAGS.has(a))
      continue;
    if (DBT_GLOBAL_VALUE_FLAGS.has(name)) {
      if (name === a)
        i++;
      continue;
    }
    if (/^-[tr]./.test(a))
      continue;
    return args.slice(i + 1).find((w) => DBT_WRITE_SUBCOMMANDS.has(w) || w === "test");
  }
  return;
}
function dbtTargetFlag(args) {
  let target;
  for (let i = 0;i < args.length; i++) {
    const a = args[i];
    if ((a === "--target" || a === "-t") && i + 1 < args.length)
      target = args[++i];
    else if (a.startsWith("--target="))
      target = a.slice("--target=".length);
    else if (/^-t[^-]/.test(a))
      target = a.slice(2);
  }
  return target;
}
function dbtCommandOf(cmd) {
  const apart = (args) => args.flatMap((a) => ((m) => m ? [...m[1]].map((o) => `-${o}`).concat(m[2] ? `-${m[2]}` : []) : [a])(/^-([dfhqvVx]+)([a-zA-Z].*)?$/.exec(a)));
  if (cmd.name === "dbt")
    return { ...cmd, args: apart(cmd.args), bare: true };
  if (!INTERPRETER_RUNNERS.has(cmd.name))
    return null;
  const run = cmd.args.indexOf("run");
  const at = cmd.args.findIndex((a, i) => i > run && /(?:^|\/)dbt$/.test(a));
  return run >= 0 && at > run ? { ...cmd, name: "dbt", args: apart(cmd.args.slice(at + 1)), bare: run === 0 && at === 1 && cmd.args[1] === "dbt" } : null;
}
function dbtProfilesFile(cmd, cwd) {
  const named = lastFlag(cmd.args, ["--profiles-dir"]) ?? cmd.env?.find((e) => e.startsWith("DBT_PROFILES_DIR="))?.slice("DBT_PROFILES_DIR=".length) ?? process.env.DBT_PROFILES_DIR;
  if (named)
    return join4(pathResolve2(cwd, expandPath(named)), "profiles.yml");
  if (existsSync2(join4(cwd, "profiles.yml")))
    return join4(cwd, "profiles.yml");
  return join4(process.env.HOME || homedir3(), ".dbt", "profiles.yml");
}
function dbtProjectDir(cmd, dir) {
  const named = lastFlag(cmd.args, ["--project-dir"]) ?? process.env.DBT_PROJECT_DIR;
  return named ? pathResolve2(dir, expandPath(named)) : dbtProjectRoot(dir) ?? dir;
}
function dbtProjectRoot(dir) {
  for (let d = dir;; d = dirname4(d)) {
    if (existsSync2(join4(d, "dbt_project.yml")))
      return d;
    if (dirname4(d) === d)
      return null;
  }
}
function dbtStoresFailures(cmd) {
  return !cmd.args.includes("--no-store-failures");
}
function exportsOnLine(cmd, name) {
  const line = cmd.script?.command ?? "";
  if (/\bset\s+-\w*a|\bset\s+-o\s+allexport\b/.test(line))
    return true;
  return [...line.matchAll(/\b(?:export|declare\s+-\w*x\w*|typeset\s+-\w*x\w*)\s+([^;&|\n]*)/g)].some((m) => m[1].replace(/["'\\]/g, "").split(/\s+/).some((w) => name.test(w.split("=")[0])));
}
function lastFlag(args, names) {
  return flagValues(args, names).at(-1);
}
function dbtTargetDatabase(cmd, dir) {
  const yaml = globalThis.Bun?.YAML;
  if (!yaml)
    return null;
  if ((cmd.env ?? []).some((e) => /^(?:DBT_|HOME=)|DATABASE/i.test(e)))
    return null;
  if (exportsOnLine(cmd, /^(?:DBT_\w*|HOME)$/))
    return null;
  if (flagValues(cmd.args, ["--vars"]).some((v) => /database|\bdb\b/i.test(v)))
    return null;
  const literal = (v) => v === undefined || !/[$`{}*?]/.test(v);
  const projectFlag = lastFlag(cmd.args, ["--project-dir"]) ?? process.env.DBT_PROJECT_DIR;
  let targetFlag = dbtTargetFlag(cmd.args) ?? process.env.DBT_TARGET;
  let profileFlag = lastFlag(cmd.args, ["--profile"]) ?? process.env.DBT_PROFILE;
  if (![projectFlag, targetFlag, profileFlag].every(literal))
    return null;
  const project = dbtProjectDir(cmd, dir);
  if (dbtSubcommand(cmd.args) === "retry") {
    const saved = dbtSavedRun(cmd, project);
    if (!saved || !["build", "run", "seed", "snapshot", "test", "clone", "compile"].includes(saved.which))
      return null;
    if (saved.vars && /database|\bdb\b/i.test(JSON.stringify(saved.vars)))
      return null;
    targetFlag = typeof saved.target === "string" ? saved.target : undefined;
    if (saved.profile !== undefined)
      profileFlag = typeof saved.profile === "string" ? saved.profile : undefined;
    if (saved.profile !== undefined && profileFlag === undefined)
      return null;
  }
  const profile = profileFlag ?? readConfigFile(join4(project, "dbt_project.yml"))?.match(/^profile:\s*['"]?([\w.-]+)['"]?\s*(?:#.*)?$/m)?.[1];
  if (!profile)
    return null;
  const file = dbtProfilesFile(cmd, dir);
  if (file !== join4(process.env.HOME || homedir3(), ".dbt", "profiles.yml"))
    return null;
  const text = readConfigFile(file);
  if (!text || text.includes("{{") || text.includes("{%"))
    return null;
  let doc;
  try {
    doc = yaml.parse(text);
  } catch {
    return null;
  }
  const entry = doc?.[profile];
  const target = targetFlag ?? entry?.target;
  const output = typeof target === "string" ? entry?.outputs?.[target] : undefined;
  if (!output || typeof output !== "object")
    return null;
  const { type, database, account } = output;
  if (type !== "snowflake" || typeof database !== "string" || !/^[A-Za-z_][A-Za-z0-9_$]*$/.test(database))
    return null;
  return { target, database: database.toUpperCase(), ...typeof account === "string" ? { account } : {} };
}
function dbtDevLogin(cmd) {
  const yaml = globalThis.Bun?.YAML;
  const scope = currentDevScope();
  const sub = dbtSubcommand(cmd.args);
  if (!yaml || !scope || !sub || sub === "retry")
    return null;
  const file = join4(process.env.HOME || homedir3(), ".dbt", "profiles.yml");
  let profiles;
  try {
    profiles = Object.values(yaml.parse(readConfigFile(file) ?? ""));
  } catch {
    return null;
  }
  const flag = dbtTargetFlag(cmd.args);
  const target = flag ?? profiles[0]?.target;
  const users = new Set(profiles.map((p) => p?.outputs?.[target]).filter((o) => o !== undefined).map((output) => {
    const { type, threads, query_tag, ...connection } = output ?? {};
    return scope.snowflake.find((e) => type === "snowflake" && trustedDevLogin(connection, file, e.login))?.login?.user;
  }));
  const [user] = users;
  if (users.size !== 1 || user === undefined)
    return null;
  const words = ["--target", target, sub, "--profiles-dir", dirname4(file)];
  const rest = cmd.args.slice(words.length);
  const others = rest.some((a) => /[$`]/.test(a)) ? [...(cmd.script?.command ?? cmd.raw).matchAll(/--profiles-dir[ =]?["']?([^\s;&|()<>"']*)/g)].map((m) => m[1]) : [];
  const pinned = words.every((w, i) => cmd.args[i] === w) && !rest.some((a) => /^-(?:-[^=]*)?[$`]/.test(a)) && [...flagValues(rest, ["--profiles-dir"]), ...others].every((d) => d === dirname4(file));
  const steers = /^(?:HOME|DBT_(?:ENGINE_)?(?:TARGET|PROFILES_DIR))$/;
  const meant = !!sqlPathCandidates(".", cmd)?.every((d) => dbtProfilesFile(cmd, d) === file) && (flag !== undefined || process.env.DBT_TARGET === undefined && profiles.every((p) => p?.target === target)) && !cmd.env?.some((e) => steers.test(e.split("=")[0])) && !exportsOnLine(cmd, steers);
  return { user, words, pinned, meant };
}
function dbtSavedRun(cmd, project) {
  if (process.env.DBT_STATE !== undefined || /^target-path\s*:/m.test(readConfigFile(join4(project, "dbt_project.yml")) ?? ""))
    return null;
  const statePath = lastFlag(cmd.args, ["--state"]) ?? lastFlag(cmd.args, ["--target-path"]) ?? process.env.DBT_TARGET_PATH ?? "target";
  if (/[$`{}*?]/.test(statePath))
    return null;
  try {
    const saved = JSON.parse(readConfigFile(join4(pathResolve2(project, statePath), "run_results.json")) ?? "")?.args;
    return saved && typeof saved === "object" ? saved : null;
  } catch {
    return null;
  }
}
var snowConnectionsFile = () => join4(process.env.HOME || homedir3(), ".snowflake", "connections.toml");
function snowConnectionSection(name) {
  const toml = globalThis.Bun?.TOML;
  try {
    const section = toml?.parse(readFileSync3(snowConnectionsFile(), "utf-8"))?.[name];
    return section && typeof section === "object" && !Array.isArray(section) ? section : null;
  } catch {
    return null;
  }
}
function snowConnectionAccount(name) {
  const account = snowConnectionSection(name)?.account;
  return typeof account === "string" ? account : null;
}
var accountKey = (a) => a.trim().toUpperCase().replace(/\.SNOWFLAKECOMPUTING\.COM$/, "");
function dbtDevTarget(cmd, dirs, steps = []) {
  const scope = currentDevScope();
  if (!scope || !dirs?.length)
    return null;
  const dev = new Set(scope.snowflake.flatMap((e) => e.databases.map((d) => d.toUpperCase())));
  const projectFile = /(?:^|\/)(?:dbt_project|profiles)\.yml$/;
  const mayPlaceProject = steps.some((s) => /^(?:mv|ln|rsync|tar|bsdtar|unzip|7z)$/.test(s.name) || /^(?:cp|install)$/.test(s.name) && s.args.some((a) => /^-[A-Za-z]*[rRa]|^--(?:recursive|archive)$/.test(a)) || s.name === "git" && s.args.some((a) => /^(?:clone|worktree|checkout|switch|restore|reset|pull|merge|stash|rebase|cherry-pick|am|apply)$/.test(a)) || s.name === "dbt" && s.args[0] === "init" || s.args.some((a) => projectFile.test(a))) || (cmd.script?.writes ?? []).some((w) => projectFile.test(w.target));
  const projectFlag = lastFlag(cmd.args, ["--project-dir"]) ?? process.env.DBT_PROJECT_DIR;
  const live = projectFlag || mayPlaceProject ? dirs : dirs.filter((d) => dbtProjectRoot(d) !== null);
  if (!live.length)
    return null;
  const devIn = (t) => t.account !== undefined && scope.snowflake.some((e) => e.databases.some((d) => d.toUpperCase() === t.database) && [snowConnectionAccount(e.connection), ...e.dbtAccounts ?? []].some((a) => a !== null && accountKey(a) === accountKey(t.account)));
  let found = null;
  for (const dir of live) {
    const t = dbtTargetDatabase(cmd, dir);
    const here = t && `dbt target ${t.target}, database ${t.database}`;
    if (!t || !dev.has(t.database) || !devIn(t) || found !== null && found !== here)
      return null;
    found = here;
  }
  return found;
}
var PG_RESTORE_VALUE_LETTERS = "dfFjLnNPStTIhpU";
var PG_RESTORE_FLAG_LETTERS = "lsvVxacCeOwW1?";
var PG_RESTORE_LONG_VALUES = new Set([
  "--dbname",
  "--host",
  "--port",
  "--username",
  "--file",
  "--format",
  "--jobs",
  "--use-list",
  "--schema",
  "--exclude-schema",
  "--function",
  "--superuser",
  "--table",
  "--trigger",
  "--index",
  "--role",
  "--section",
  "--exclude-database"
]);
var PG_RESTORE_SHORT_NAMES = { d: "--dbname", h: "--host", p: "--port", U: "--username", f: "--file", l: "--list", c: "--clean" };
function pgRestoreOptions(args) {
  const out = [];
  for (let i = 0;i < args.length; i++) {
    const a = args[i];
    if (a.startsWith("--")) {
      const eq = a.indexOf("=");
      const name = eq < 0 ? a : a.slice(0, eq);
      out.push([name, PG_RESTORE_LONG_VALUES.has(name) ? eq < 0 ? args[++i] : a.slice(eq + 1) : undefined]);
      continue;
    }
    if (a.length > 1 && a.startsWith("-")) {
      for (let j = 1;j < a.length; j++) {
        const name = PG_RESTORE_SHORT_NAMES[a[j]] ?? `-${a[j]}`;
        if (PG_RESTORE_FLAG_LETTERS.includes(a[j])) {
          out.push([name, undefined]);
          continue;
        }
        if (!PG_RESTORE_VALUE_LETTERS.includes(a[j]))
          return null;
        out.push([name, j + 1 < a.length ? a.slice(j + 1) : args[++i]]);
        break;
      }
    }
  }
  return out;
}
function pgRestoreWrites(args) {
  if (["--help", "-?", "--version", "-V"].includes(args[0]))
    return false;
  const opts = pgRestoreOptions(args);
  if (opts === null)
    return true;
  return opts.some(([o]) => o === "--dbname") && !opts.some(([o]) => o === "--list");
}
function pgRestoreTarget(args) {
  const opts = pgRestoreOptions(args);
  if (!opts)
    return null;
  const last = (o) => opts.filter(([n]) => n === o).pop()?.[1];
  const db = last("--dbname");
  if (db === undefined || db.includes("=") || /^postgres(?:ql)?:\/\//.test(db))
    return null;
  return { host: last("--host"), port: last("--port"), noPsqlrc: true };
}
var PG_RESTORE_UNNAMED = "this pg_restore writes into a database the guard can't name, through a variable or libpq's defaults, so it is refused instead of sent for approval. Write the server out in the command and keep the password out of it: -h <host> -p <port> -U <user> -d <db>, with the password in ~/.pgpass or PGPASSWORD=\"$VAR\". That goes to a person for approval, unless it is a listed dev database. For a scratch Postgres, write out the host, port, user and database that `scratch-pg url <db>` prints, on a line with no variables or substitutions: it then runs without approval when scratch-pg's cluster is what listens there, and goes to a person for approval otherwise.";
function unresolvedPgRestoreTargetFix(cmd) {
  if (cmd.name !== "pg_restore" || !pgRestoreWrites(cmd.args))
    return null;
  const literal = (v) => !/[$`\\]/.test(v);
  if ((pgRestoreOptions(cmd.args) ?? []).some(([o, v]) => o === "--dbname" && v !== undefined && !literal(v)))
    return PG_RESTORE_UNNAMED;
  for (const assignment of cmd.env ?? []) {
    const m = assignment.match(/^PGHOST(?:ADDR)?=(.+)$/);
    if (m && literal(m[1]))
      return null;
  }
  for (const [option, value] of pgRestoreOptions(cmd.args) ?? []) {
    if (value === undefined || !literal(value))
      continue;
    if (option === "--host" && value)
      return null;
    if (option === "--dbname" && (value.match(PG_URI_HOSTS_RE)?.[1] || [...value.matchAll(PG_CONNINFO_HOST_RE)].length))
      return null;
  }
  return PG_RESTORE_UNNAMED;
}
function unresolvedSnowConnectionFix(cmd, reason) {
  if (cmd.name !== "snow" || cmd.args[0] !== "sql" || !reason)
    return null;
  const written = writtenArgs(cmd);
  let named = null;
  for (let i = 1;i < cmd.args.length; i++) {
    const a = cmd.args[i];
    if (a === "-x" || a === "--temporary-connection")
      return null;
    const m = /^(?:-c|--connection)(?:=([\s\S]*))?$/.exec(a) ?? /^-c([\s\S]+)$/.exec(a);
    if (!m)
      continue;
    const at = m[1] === undefined ? i + 1 : i;
    if (at >= cmd.args.length)
      return null;
    const word = written?.[at] ?? cmd.args[at];
    named = isLiteralShellWord(word) ? m[1] ?? cmd.args[at] : "";
    if (at > i)
      i++;
  }
  if (named)
    return null;
  const why = named === null ? "names no connection, so it runs on snow's default one, which its config and environment choose" : "takes its connection from an expansion the guard can't read";
  return `${reason}: this snow step ${why}, so the guard can't tell which account and login it writes with, and it is refused instead of sent for approval. Write the connection out: snow sql -c <connection> \u2026. A listed dev connection then runs without approval, and any other goes to a person for approval.`;
}
function writeEffect(st, dialect, held = false) {
  const target = writeTarget(st.text);
  const object = target ? target.parts.join(".") : null;
  return {
    title: `${st.pattern} in ${dialect}${object ? ` ${object}` : ""}`,
    effect: held ? `Runs ${st.pattern}${object ? ` on ${code(object)}` : ""}: ${code(clip(oneLine(st.text), 160))}.` : `Runs ${st.pattern}${object ? ` on ${code(object)}` : ""}, on a target the guard can't prove is dev: ${code(clip(oneLine(st.text), 160))}.`,
    plain: `Changes ${object ? code(object) : "data"} with ${st.pattern}`,
    note: held ? "(held for how the step is written)" : "(a target the guard can't prove is dev)"
  };
}
function egressRule(text) {
  return [...SQL_EGRESS_PATTERNS, ...SQL_EGRESS_LEADS].find((r) => text === r.label || text.includes(`(${r.label})`));
}
function egressEffectsIn(texts, dialect) {
  const sentOut = new Set;
  const out = [];
  for (const text of texts) {
    for (const seg of [{ text }, ...sqlStatements(text)]) {
      const hit = egressIn(seg.text);
      if (!hit || hit === "unreadable" || sentOut.has(oneLine(hit.statement)))
        continue;
      sentOut.add(oneLine(hit.statement));
      out.push(egressEffect({ pattern: hit.pattern, text: hit.statement }, dialect));
    }
  }
  return out;
}
function cardUndo(effects, egress, place) {
  if (effects.length > 0 && effects.every((e) => e.undo)) {
    return { undo: [...new Set(effects.map((e) => e.undo))].join(" "), loss: [...new Set(effects.map((e) => e.loss).filter(Boolean))].join("; ") };
  }
  const sent = egress.find((e) => !e.undo);
  return sent ? { undo: `none for data that has left the ${place}; it can't be called back.`, loss: sent.loss ?? `data that has left the ${place} can't be called back` } : null;
}
function egressEffect(hit, dialect) {
  const rule = egressRule(hit.pattern);
  const does = rule?.effect ?? "Sends data out of the account";
  return {
    title: rule?.title?.replace("{dialect}", dialect) ?? `Send ${dialect} data out of the account (${hit.pattern})`,
    effect: `${does} (${hit.pattern}): ${code(clip(oneLine(hit.text), 160))}.`,
    plain: `${does} (${hit.pattern})`,
    loss: rule?.loss ?? "data that has left the account can't be called back",
    undo: rule?.undo
  };
}
function topLevelWhere(text, skeleton) {
  let depth = 0;
  let flat = "";
  for (let i = 0;i < skeleton.length; i++) {
    const c = skeleton[i];
    if (c === "(")
      depth++;
    flat += depth > 0 ? " " : c;
    if (c === ")" && depth > 0)
      depth--;
  }
  const where = /\bWHERE\b/i.exec(flat);
  if (!where)
    return null;
  const returning = /\bRETURNING\b/i.exec(flat.slice(where.index));
  const condition = oneLine(text.slice(where.index + where[0].length, returning ? where.index + returning.index : text.length));
  return condition || null;
}
var SQL_OBJECT = String.raw`([^\s;(]+)`;
function sqlEffect(st, dialect, whereElsewhere) {
  const { pattern } = st;
  const s = oneLine(st.text.slice(0, STATEMENT_MAX_CHARS));
  const unsure = (verb, table, rows) => {
    const elsewhere = whereElsewhere(verb, table);
    return `${rows} The guard couldn't fully parse this statement, so it can't tell which rows, and the guard rule below may be misreading it.` + (elsewhere ? ` Read another way, it is limited to rows where ${code(clip(elsewhere, 160))}.` : "");
  };
  let m;
  if (pattern === "DROP" && (m = s.match(new RegExp(String.raw`^DROP\s+(MATERIALIZED\s+VIEW|\w+)\s+(?:IF\s+EXISTS\s+)?` + SQL_OBJECT, "i")))) {
    const kind = m[1].toLowerCase().replace(/\s+/g, " ");
    const contents = kind === "schema" || kind === "database" ? " and every table and view in it" : "";
    return {
      title: `Drop ${dialect} ${kind} ${m[2]}`,
      effect: `Deletes the ${kind} ${code(m[2])}${contents}, with all data.`,
      plain: `Deletes the ${kind} ${code(m[2])}${contents} and all its data`
    };
  }
  if (pattern === "TRUNCATE" && (m = s.match(new RegExp(String.raw`^TRUNCATE\s+(?:TABLE\s+)?(?:IF\s+EXISTS\s+)?` + SQL_OBJECT, "i")))) {
    return { title: `Empty ${dialect} table ${m[1]}`, effect: `Deletes every row in ${code(m[1])}.`, plain: `Deletes every row of the table ${code(m[1])}` };
  }
  if (pattern === "DELETE FROM" && (m = s.match(new RegExp(String.raw`^DELETE\s+FROM\s+` + SQL_OBJECT, "i")))) {
    const title = `Delete rows from ${dialect} table ${m[1]}`;
    if (!st.parsed) {
      return { title, effect: unsure("DELETE", m[1], `Deletes rows in ${code(m[1])}.`), plain: `Deletes rows from the table ${code(m[1])}`, note: "(the guard couldn't tell which rows)" };
    }
    const where = topLevelWhere(st.text, st.skeleton);
    if (where)
      return { title, effect: `Deletes the rows in ${code(m[1])} where ${code(clip(where, 200))}.`, plain: `Deletes some rows from the table ${code(m[1])}` };
    return HAS_WHERE.test(st.skeleton) ? { title, effect: `Deletes rows in ${code(m[1])} chosen by a condition inside a subquery.`, plain: `Deletes rows from the table ${code(m[1])}` } : { title, effect: `Deletes every row in ${code(m[1])} (no WHERE clause).`, plain: `Deletes every row of the table ${code(m[1])}` };
  }
  if (pattern === "CREATE OR REPLACE" && (m = s.match(new RegExp(String.raw`^CREATE\s+OR\s+REPLACE\s+((?:(?:TEMP|TEMPORARY|EXTERNAL|MATERIALIZED|TRANSIENT|SECURE)\s+)*\w+)\s+(?:IF\s+NOT\s+EXISTS\s+)?` + SQL_OBJECT, "i")))) {
    const kind = m[1].toLowerCase().replace(/\s+/g, " ");
    return /table/.test(kind) ? {
      title: `Replace ${dialect} ${kind} ${m[2]}`,
      effect: `If ${code(m[2])} already exists, it is dropped with all its rows and recreated from this statement.`,
      plain: `Replaces the table ${code(m[2])}, deleting every row it holds now`
    } : {
      title: `Replace ${dialect} ${kind} ${m[2]}`,
      effect: `Overwrites the existing definition of ${kind} ${code(m[2])}.`,
      plain: `Replaces the ${kind} ${code(m[2])}`,
      loss: "its old definition is lost unless it is saved somewhere else"
    };
  }
  if (pattern === "INSERT OVERWRITE" && (m = s.match(new RegExp(String.raw`^INSERT\s+OVERWRITE\s+(?:INTO\s+)?(?:TABLE\s+)?` + SQL_OBJECT, "i")))) {
    return {
      title: `Overwrite ${dialect} table ${m[1]}`,
      effect: `Deletes every row in ${code(m[1])} and replaces them with the query result.`,
      plain: `Replaces every row of the table ${code(m[1])}`
    };
  }
  if (pattern === "MERGE" && (m = s.match(new RegExp(String.raw`^MERGE\s+INTO\s+` + SQL_OBJECT, "i")))) {
    return {
      title: `Merge into ${dialect} table ${m[1]}`,
      effect: `Inserts, updates or deletes rows in ${code(m[1])} as the MERGE rules say.`,
      plain: `Adds, changes or deletes rows in the table ${code(m[1])}`
    };
  }
  if (pattern === "ALTER ... DROP" && (m = s.match(new RegExp(String.raw`^ALTER\s+(\w+)\s+(?:IF\s+EXISTS\s+)?` + SQL_OBJECT + String.raw`[\s\S]*?\bDROP\s+((?:COLUMN|CONSTRAINT|PARTITION)\s+)?(?:IF\s+EXISTS\s+)?([^\s,;]+)`, "i")))) {
    const what = `${(m[3] ?? "").toLowerCase()}${m[4]}`;
    return {
      title: `Drop ${what} from ${dialect} ${m[1].toLowerCase()} ${m[2]}`,
      effect: `Removes ${code(what)} from ${code(m[2])}; any data it held is deleted.`,
      plain: `Removes ${code(what)} and the data it holds from ${code(m[2])}`
    };
  }
  if (pattern === "UPDATE without WHERE" && (m = s.match(new RegExp(String.raw`^UPDATE\s+(?:ONLY\s+)?` + SQL_OBJECT, "i")))) {
    return st.parsed ? {
      title: `Update every row in ${dialect} table ${m[1]}`,
      effect: `Rewrites every row in ${code(m[1])} (no WHERE clause).`,
      plain: `Changes every row of the table ${code(m[1])}`
    } : {
      title: `Update rows in ${dialect} table ${m[1]}`,
      effect: unsure("UPDATE", m[1], `Changes rows in ${code(m[1])}.`),
      plain: `Changes rows in the table ${code(m[1])}`,
      note: "(the guard couldn't tell which rows)"
    };
  }
  if (pattern === "DROP OWNED") {
    return {
      title: `Drop everything a ${dialect} role owns (DROP OWNED)`,
      effect: `Deletes every object the named roles own in this database, with its data, and revokes their privileges. With CASCADE, objects of other roles that depend on them go too: ${code(clip(s, 160))}.`,
      plain: "Deletes the tables and other objects a role owns, with their data, and with CASCADE the objects that depend on them",
      loss: "the deleted tables and their data can't be recovered without a backup"
    };
  }
  if (PG_PRIVILEGE_LABELS.has(pattern)) {
    return {
      title: `Change ${dialect} roles or privileges (${pattern})`,
      effect: `Changes who can sign in, or what a role can read or change: ${code(clip(s, 160))}.`,
      plain: "Changes who can sign in to the database, or what they can read or change",
      loss: "a login, grant or owner stays in place until someone reverses it"
    };
  }
  return { title: `Run destructive ${dialect} SQL (${pattern})`, effect: `Runs a ${pattern} statement.`, plain: `Runs a ${pattern} statement that can delete or overwrite data` };
}
function flagValues(args, names) {
  const out = [];
  for (let i = 0;i < args.length; i++) {
    for (const name of names) {
      if (args[i] === name && i + 1 < args.length)
        out.push(args[i + 1]);
      else if (name.length > 2 && args[i].startsWith(`${name}=`))
        out.push(args[i].slice(name.length + 1));
    }
  }
  return out;
}
function flagValue(args, names) {
  return flagValues(args, names)[0];
}
function flagList(args, names) {
  const out = [];
  for (let i = 0;i < args.length; i++) {
    for (const name of names) {
      if (args[i].startsWith(`${name}=`))
        out.push(args[i].slice(name.length + 1));
      if (args[i] !== name)
        continue;
      for (let j = i + 1;j < args.length && !args[j].startsWith("-"); j++)
        out.push(args[j]);
    }
  }
  return out.flatMap((v) => v.split(/[\s,]+/)).filter(Boolean);
}
function databaseParts(cmd) {
  const parts = [];
  if (cmd.name === "snow") {
    const conn = flagValue(cmd.args, ["-c", "--connection"]) ?? cmd.args.map((a) => /^-c([^-][\s\S]*)$/.exec(a)?.[1]).find((v) => v !== undefined);
    const role = flagValue(cmd.args, ["--role"]);
    const db = flagValue(cmd.args, ["--database", "--dbname"]);
    if (conn)
      parts.push(["connection", conn]);
    if (role)
      parts.push(["role", role]);
    if (db)
      parts.push(["database", db]);
  } else if (cmd.name === "psql") {
    const target = libpqTarget(cmd.args, cmd.env ?? []);
    if (target.verbatim)
      for (const word of target.verbatim)
        parts.push(["connects using", word]);
    else {
      for (const host of target.hosts)
        parts.push(["host", host]);
      if (target.database)
        parts.push(["database", target.database]);
    }
    if (target.hidden)
      parts.push(["or a server named in", target.hidden]);
  }
  return parts;
}
var PSQL_VALUE_LETTERS = "cdfFhLoPpRTUv";
var PSQL_FLAG_LETTERS = "aAbeElnqsSHtwWxXz01V?";
var PSQL_LONG_OPTIONS = {
  "echo-all": { letter: "a", value: "none" },
  "no-align": { letter: "A", value: "none" },
  command: { letter: "c", value: "required" },
  dbname: { letter: "d", value: "required" },
  "echo-queries": { letter: "e", value: "none" },
  "echo-errors": { letter: "b", value: "none" },
  "echo-hidden": { letter: "E", value: "none" },
  file: { letter: "f", value: "required" },
  "field-separator": { letter: "F", value: "required" },
  "field-separator-zero": { letter: "z", value: "none" },
  host: { letter: "h", value: "required" },
  html: { letter: "H", value: "none" },
  list: { letter: "l", value: "none" },
  "log-file": { letter: "L", value: "required" },
  "no-readline": { letter: "n", value: "none" },
  "single-transaction": { letter: "1", value: "none" },
  output: { letter: "o", value: "required" },
  port: { letter: "p", value: "required" },
  pset: { letter: "P", value: "required" },
  quiet: { letter: "q", value: "none" },
  "record-separator": { letter: "R", value: "required" },
  "record-separator-zero": { letter: "0", value: "none" },
  "single-step": { letter: "s", value: "none" },
  "single-line": { letter: "S", value: "none" },
  "tuples-only": { letter: "t", value: "none" },
  "table-attr": { letter: "T", value: "required" },
  username: { letter: "U", value: "required" },
  set: { letter: "v", value: "required" },
  variable: { letter: "v", value: "required" },
  version: { letter: "V", value: "none" },
  "no-password": { letter: "w", value: "none" },
  password: { letter: "W", value: "none" },
  expanded: { letter: "x", value: "none" },
  "no-psqlrc": { letter: "X", value: "none" },
  help: { value: "optional" },
  csv: { value: "none" }
};
function psqlLongName(name) {
  const matches = name in PSQL_LONG_OPTIONS ? [name] : Object.keys(PSQL_LONG_OPTIONS).filter((n) => n.startsWith(name));
  return matches.length === 1 ? matches[0] : undefined;
}
function psqlOptions(args, posixlyCorrect = false) {
  const operands = [];
  const last = {};
  const written = [];
  const take = (letter, value, text) => {
    if (letter === "h")
      last.host = value;
    if (letter === "d")
      last.dbname = value;
    if (letter === "h" || letter === "p")
      written.push({ text });
    if (letter === "d")
      written.push({ text, dbname: value });
  };
  for (let i = 0;i < args.length; i++) {
    const a = args[i];
    if (a === "--") {
      operands.push(...args.slice(i + 1));
      break;
    }
    if (posixlyCorrect && !(a.length > 1 && a.startsWith("-"))) {
      operands.push(...args.slice(i));
      break;
    }
    if (a.startsWith("--")) {
      const eq = a.indexOf("=");
      const name = a.slice(2, eq < 0 ? undefined : eq);
      const option = PSQL_LONG_OPTIONS[psqlLongName(name) ?? ""];
      if (!option || option.value === "none" && eq >= 0)
        continue;
      if (option.value === "required") {
        const value = eq >= 0 ? a.slice(eq + 1) : args[++i];
        if (value !== undefined)
          take(option.letter, value, eq >= 0 ? a : `${a} ${value}`);
      }
      continue;
    }
    if (a.length > 1 && a.startsWith("-")) {
      for (let j = 1;j < a.length; j++) {
        if (PSQL_VALUE_LETTERS.includes(a[j])) {
          const attached = a.slice(j + 1);
          const value = attached !== "" ? attached : args[++i];
          if (value !== undefined)
            take(a[j], value, attached !== "" ? a : `${a} ${value}`);
          break;
        }
        if (!PSQL_FLAG_LETTERS.includes(a[j]))
          break;
      }
      continue;
    }
    operands.push(a);
  }
  return { last, written, operands };
}
function psqlPosixlyCorrect(env, host = LIVE_LOCAL_PG_HOST) {
  return host.env.POSIXLY_CORRECT !== undefined || env.some((e) => e.startsWith("POSIXLY_CORRECT="));
}
function connectionParams(s) {
  const decode = (v) => {
    try {
      return decodeURIComponent(v);
    } catch {
      return v;
    }
  };
  const uri = /^postgres(?:ql)?:\/\/([^/?#]*)(?:\/([^?#]*))?(?:\?([^#]*))?/.exec(s);
  if (uri) {
    const out = [];
    const authority = s.indexOf("//") + 2;
    const at = uri[1].lastIndexOf("@");
    const colon = at < 0 ? -1 : uri[1].slice(0, at).indexOf(":");
    if (colon >= 0)
      out.push({ key: "password", value: decode(uri[1].slice(colon + 1, at)), raw: uri[1].slice(colon + 1, at), start: authority + colon + 1, end: authority + at });
    const hosts = uri[1].slice(at + 1).split(",").map((spec) => spec.startsWith("[") ? spec.slice(1, spec.indexOf("]")) : spec.replace(/:\d*$/, "")).map(decode).filter(Boolean);
    if (hosts.length)
      out.push({ key: "host", value: hosts.join(","), raw: uri[1].slice(at + 1), start: authority + at + 1, end: authority + uri[1].length });
    const path = authority + uri[1].length + 1;
    if (uri[2])
      out.push({ key: "dbname", value: decode(uri[2]), raw: uri[2], start: path, end: path + uri[2].length });
    if (uri[3] !== undefined) {
      let pos = s.indexOf("?", authority + uri[1].length) + 1;
      for (const pair of uri[3].split("&")) {
        const eq = pair.indexOf("=");
        if (eq > 0)
          out.push({ key: decode(pair.slice(0, eq)), value: decode(pair.slice(eq + 1)), raw: pair.slice(eq + 1), start: pos + eq + 1, end: pos + pair.length });
        pos += pair.length + 1;
      }
    }
    return out;
  }
  if (!s.includes("="))
    return null;
  const out = [];
  const pair = /[ \t\n\v\f\r]*(\w+)[ \t\n\v\f\r]*=[ \t\n\v\f\r]*(?:'((?:\\[\s\S]|[^'\\])*)'|((?:\\[\s\S]|[^ \t\n\v\f\r\\])+))[ \t\n\v\f\r]*/y;
  while (pair.lastIndex < s.length) {
    const at = pair.lastIndex;
    const m = pair.exec(s);
    if (!m)
      return null;
    const raw = m[2] !== undefined ? `'${m[2]}'` : m[3];
    const start = s.indexOf(raw, at + m[0].indexOf("=") + 1);
    out.push({ key: m[1], value: (m[2] ?? m[3]).replace(/\\([\s\S])/g, "$1"), raw, start, end: start + raw.length });
  }
  return out;
}
var isLibpqCredentialKey = (key) => LIBPQ_CREDENTIAL_KEYS.includes(key.toLowerCase());
function conninfoCredential(s, templates = false) {
  return (connectionParams(s) ?? []).some((p) => isLibpqCredentialKey(p.key) && libpqLiteral(p.raw, p.value) && !(templates && templatePlaceholder(p.value)));
}
var libpqLiteral = (raw, value) => value !== "" && !/[$\x60]/.test(raw);
function sqlConninfoCredential(sql, depth = 0) {
  const literals = [];
  const { skeleton } = sqlSkeleton(sql, false, true, false, literals);
  return literals.some((lit) => {
    const body = sql[lit.start] === "$" && /\b(?:DO(?:\s+LANGUAGE\s+\w+)?|AS)\s*$/i.test(skeleton.slice(0, lit.start));
    if (body && depth < SQL_RECURSION_LIMIT && sqlConninfoCredential(lit.value, depth + 1))
      return true;
    const params = connectionParams(lit.value);
    if (!params)
      return false;
    const before = skeleton.slice(skeleton.lastIndexOf(";", lit.start) + 1, lit.start);
    const live = /\b(?:CREATE|ALTER)\s+SUBSCRIPTION\b[\s\S]*\bCONNECTION\s*E?$/i.test(before) || /\b(?:CREATE|ALTER)\s+(?:SERVER|USER\s+MAPPING)\b[\s\S]*\bOPTIONS\s*\([^)]*$/i.test(before);
    if (live)
      return conninfoCredential(lit.value);
    return (/^postgres(?:ql)?:\/\//.test(lit.value) || params.some((p) => /^(?:host|hostaddr|dbname|user|port|service)$/.test(p.key))) && conninfoCredential(lit.value, true);
  });
}
function libpqCredentialWritten(cmd) {
  if (!PG_DIRECT_CLIENTS.has(cmd.name))
    return false;
  const literal = libpqLiteral;
  const words = [...cmd.args, ...(cmd.env ?? []).map((e) => e.slice(e.indexOf("=") + 1))];
  const extracted = cmd.name === "psql" ? psqlOptions(cmd.args).written.flatMap((w) => w.dbname === undefined ? [] : [w.dbname]) : [];
  const inputs = [...words.flatMap((w) => [w, /^--[^=]+=([\s\S]*)$/.exec(w)?.[1], /^-[A-Za-z]([\s\S]+)$/.exec(w)?.[1]]), ...extracted].filter((v) => v !== undefined);
  if (inputs.some((s) => conninfoCredential(s)))
    return true;
  return (cmd.env ?? []).some((e) => {
    const m = /^PG([A-Z]+)=([\s\S]*)$/.exec(e);
    return !!m && isLibpqCredentialKey(m[1]) && literal(m[2], m[2]);
  });
}
function libpqTarget(args, env = []) {
  const { last, written, operands } = psqlOptions(args, psqlPosixlyCorrect(env));
  const list = (v) => (v ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  const given = last.dbname ?? operands[0];
  const hidden = given !== undefined && /[$\x60]/.test(given) ? given : undefined;
  const dbname = hidden ? undefined : given;
  const params = dbname === undefined ? null : connectionParams(dbname);
  const lastOf = (k) => params?.filter((p) => p.key === k).at(-1)?.value;
  const conn = params ? { host: lastOf("host"), hostaddr: lastOf("hostaddr"), dbname: lastOf("dbname") } : null;
  const envHost = env.map((a) => /^PGHOST=([^$\x60]*)$/.exec(a)?.[1]).filter((v) => v !== undefined).at(-1);
  const host = conn?.host ?? last.host ?? envHost;
  const paired = conn?.hostaddr !== undefined || env.some((a) => a.startsWith("PGHOSTADDR=")) || (host ?? "").split(",").length > 1;
  return {
    hosts: list(host),
    hostaddrs: list(conn?.hostaddr),
    database: conn ? conn.dbname : dbname,
    hidden,
    verbatim: paired ? connectionWords(written, env, last.dbname === undefined ? operands[0] : undefined) : undefined,
    named: given === undefined ? undefined : last.dbname !== undefined ? "option" : "operand",
    conninfo: conn !== null
  };
}
function connectionWords(written, env, operand) {
  const withheld = (text, value) => {
    const offset = text.length - value.length;
    const secrets = (connectionParams(value) ?? []).filter((p) => isLibpqCredentialKey(p.key)).sort((a, b) => b.start - a.start);
    return secrets.reduce((t, p) => t.slice(0, offset + p.start) + "<withheld>" + t.slice(offset + p.end), text);
  };
  const words = [...env.filter((a) => /^PG(?:HOST|HOSTADDR|PORT|DATABASE)=/.test(a)), ...written.map((w) => w.dbname === undefined ? w.text : withheld(w.text, w.dbname))];
  if (operand !== undefined)
    words.push(withheld(operand, operand));
  return words;
}
function databaseLine(cmd) {
  const all = databaseParts(cmd);
  const using = all.filter(([k]) => k === "connects using").map(([, v]) => code(v));
  const parts = all.filter(([k]) => k !== "connects using").map(([k, v]) => `${k} ${code(v)}`);
  if (cmd.name === "snow" && !all.some(([k]) => k === "connection"))
    parts.unshift("default connection");
  const lines = [parts.length ? `Database: ${parts.join(" \xB7 ")}` : "", using.length ? `Connects using: ${using.join(" \xB7 ")}` : ""].filter(Boolean);
  return lines.length ? lines.join(`
`) : null;
}
function databasePlace(cmd, dialect) {
  const all = databaseParts(cmd);
  const parts = new Map(all);
  if (cmd.name === "snow")
    return `in Snowflake (${parts.has("connection") ? `connection ${code(parts.get("connection"))}` : "the default connection"})`;
  const db = parts.get("database");
  if (parts.has("connects using"))
    return `in a ${dialect} database on the server its connection parameters choose (Connects using, below)`;
  const servers = all.filter(([k]) => k === "host").map(([, v]) => code(v));
  const hidden = parts.get("or a server named in");
  const on = servers.length ? ` on ${servers.join(" or ")}` : "";
  const named = hidden ? servers.length ? `, or on a server ${code(hidden)} names` : ` on a server ${code(hidden)} names` : "";
  return db || servers.length || hidden ? `in the ${dialect} database${db ? ` ${code(db)}` : ""}${on}${named}` : `in a ${dialect} database`;
}
function sqlStep(dialect, cmd, held) {
  const snowRead = (t) => {
    const lexed = snowLexed(t);
    return lexed.exact ? lexed.text : t;
  };
  const readings = sqlInputOf(cmd).texts.flatMap((t) => (cmd.name === "psql" ? psqlStatementTexts(t) : [cmd.name === "snow" ? snowRead(t) : t]).map((text, i) => ({ text, guessed: i > 0 })));
  const segments = readings.map((r) => SQL_PREFILTER.test(r.text) ? sqlStatements(r.text) : []);
  const writesOf = readings.map((r) => writeStatements(r.text));
  const onTarget = new Map;
  const targetIn = (reading, verb, table) => {
    const key = `${reading} ${verb} ${table}`;
    let entry = onTarget.get(key);
    if (!entry) {
      const head = new RegExp(String.raw`^${verb === "UPDATE" ? "UPDATE" : String.raw`DELETE\s+FROM`}\s+${table.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?=[\s(]|$)`, "i");
      const list = [];
      const before = [];
      for (const seg of segments[reading]) {
        before.push(list.length);
        if (head.test(seg.skeleton))
          list.push(seg);
      }
      onTarget.set(key, entry = { list, before });
    }
    return entry;
  };
  const wheres = new Map;
  const whereAt = (verb, table, nth) => {
    const key = `${verb} ${table} ${nth}`;
    if (wheres.has(key))
      return wheres.get(key);
    const found = new Set;
    let vetoed = false;
    readings.forEach(({ guessed }, r) => {
      const st = guessed ? undefined : targetIn(r, verb, table).list[nth];
      if (!st?.parsed)
        return;
      const where = topLevelWhere(st.text, st.skeleton);
      if (where)
        found.add(where);
      else
        vetoed = true;
    });
    const where = !vetoed && found.size === 1 ? [...found][0] : null;
    wheres.set(key, where);
    return where;
  };
  const statements = [];
  const listed = new Map;
  readings.forEach(({ text, guessed }, r) => {
    const inReading = new Map;
    const segs = segments[r];
    let next = 0;
    for (const st of destructiveStatements(text, 0, true, false, cmd.name === "psql")) {
      if (cmd.name === "snow" && st.pattern === "CREATE OR REPLACE" && !findDestructiveSqlStatement(snowTempTablesAsSelect(st.text)))
        continue;
      const found = { ...st, parsed: st.parsed && !guessed };
      let at = -1;
      for (let i = next;i < segs.length; i++) {
        if (segs[i].text === st.text && segs[i].skeleton === st.skeleton) {
          at = i;
          next = i + 1;
          break;
        }
      }
      const whereElsewhere = (verb, table) => at < 0 ? null : whereAt(verb, table, targetIn(r, verb, table).before[at]);
      const effect = sqlEffect(found, dialect, whereElsewhere);
      const key = found.parsed ? `parsed\x00${found.pattern}\x00${oneLine(found.text)}` : `unparsed\x00${effect.title}`;
      const n = (inReading.get(key) ?? 0) + 1;
      inReading.set(key, n);
      if (n <= (listed.get(key) ?? 0))
        continue;
      listed.set(key, n);
      statements.push({ ...found, effect, reading: r });
    }
  });
  const egress = [];
  const writes = [];
  const meta = cmd.name === "psql" ? sqlInputOf(cmd).texts.map(psqlMetaWrite).find((m) => m !== null) : null;
  if (meta)
    writes.push(writeEffect({ pattern: meta.pattern, text: meta.statement }, dialect));
  const textKey = (text) => text.replace(/('(?:[^']|'')*'|"(?:[^"]|"")*"|\$(\w*)\$[\s\S]*?\$\2\$)|--[^\n]*|\/\*[\s\S]*?\*\//g, (_m, quoted) => quoted ?? " ").replace(/('(?:[^']|'')*'|"(?:[^"]|"")*"|\$(\w*)\$[\s\S]*?\$\2\$)|\s+/g, (_m, quoted) => quoted ?? " ").trim();
  const objectKey = (text) => {
    const target = writeTarget(text);
    const verb = /^\s*([A-Za-z]+)/.exec(text)?.[1]?.toUpperCase() ?? "";
    return target ? `${verb} ${target.kind} ${target.parts.join(".")}` : null;
  };
  const textKeys = new Set;
  const objectKeys = new Set(statements.map((st) => objectKey(st.text)).filter((k) => k !== null));
  const primary = writesOf.findIndex((writes) => writes.length > 0);
  const fileArgs = new Set(cmd.args.filter((_, i) => /^(?:-f|--file|--filename)$/.test(cmd.args[i - 1] ?? "")));
  egress.push(...egressEffectsIn(readings.map((r) => r.text), dialect));
  writesOf.forEach((found, reading) => {
    if (primary >= 0 && reading > primary) {
      for (const st of found) {
        const byObject = objectKey(st.text);
        if (egressIn(st.text) || fileArgs.has(st.text.trim()) || textKeys.has(textKey(st.text)) || byObject !== null && objectKeys.has(byObject))
          continue;
        textKeys.add(textKey(st.text));
        if (byObject !== null)
          objectKeys.add(byObject);
        writes.push(writeEffect(st, dialect, held !== undefined));
      }
      return;
    }
    const destructiveHere = new Set(statements.filter((st) => st.reading === reading).map((st) => oneLine(st.text)));
    const destructiveElsewhere = new Set(statements.filter((st) => st.reading !== reading).map((st) => objectKey(st.text)).filter((k) => k !== null));
    for (const st of found) {
      if (destructiveHere.has(oneLine(st.text)) || egressIn(st.text) || fileArgs.has(st.text.trim()))
        continue;
      const byObject = objectKey(st.text);
      if (byObject !== null && destructiveElsewhere.has(byObject) && !statements.some((s) => s.reading === reading && objectKey(s.text) === byObject))
        continue;
      textKeys.add(textKey(st.text));
      if (byObject !== null)
        objectKeys.add(byObject);
      writes.push(writeEffect(st, dialect, held !== undefined));
    }
  });
  const effects = [...egress, ...statements.map((st) => st.effect), ...writes];
  const lines = effects.slice(0, 3).map((effect, i) => `${i === 0 ? "If you approve:" : "And:"} ${effect.effect}`);
  if (effects.length > 3) {
    const rest = effects.slice(3);
    lines.push(`And ${rest.length} more: ${clip([...new Set(rest.map((e) => e.title))].join("; "), 400)}`);
  }
  const first = effects[0];
  let label = first?.title ?? `Run destructive ${dialect} SQL`;
  if (effects.length > 1)
    label += ` (+${effects.length - 1} more)`;
  const kinds = egress.length || writes.length ? "that change or send data" : "that can delete or overwrite data";
  const more = effects.length > 1 ? `, plus ${effects.length - 1} more statement${effects.length > 2 ? "s" : ""} ${kinds}` : "";
  const plain = first ? `${first.plain} ${databasePlace(cmd, dialect)}${first.note ? ` ${first.note}` : ""}${more}` : `Runs ${dialect} commands the guard couldn't fully check ${databasePlace(cmd, dialect)}, so it can't say what they change`;
  if (held !== undefined)
    lines.push(held);
  const undo = cardUndo(effects, egress, dialect === "Snowflake" ? "account" : "database");
  lines.push(undo ? `Undo: ${undo.undo}` : dialect === "Snowflake" ? "Undo: only through Snowflake Time Travel or UNDROP, and only within the retention window." : "Undo: only from a backup.");
  const db = databaseLine(cmd);
  if (db)
    lines.push(db);
  return {
    label,
    lines,
    plain: {
      what: plain,
      loss: undo?.loss ?? first?.loss ?? (dialect === "Snowflake" ? "only Snowflake Time Travel can bring back what it deletes or overwrites, and only for a limited time" : "only a backup can bring back what it deletes or overwrites")
    }
  };
}
function defaultDbtTarget(cwd, cmd, profileOverride) {
  if (!cwd)
    return null;
  const project = readConfigFile(join4(dbtProjectDir(cmd, cwd), "dbt_project.yml"));
  const profile = profileOverride ?? lastFlag(cmd.args, ["--profile"]) ?? project?.match(/^profile:\s*['"]?([\w.-]+)/m)?.[1];
  const profiles = readConfigFile(dbtProfilesFile(cmd, cwd));
  if (!profile || !profiles)
    return null;
  const block = profiles.split(new RegExp(`^${profile.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}:\\s*$`, "m"))[1];
  return block?.split(/^\S/m)[0].match(/(?=t)(?<=^\s+)target:\s*['"]?([\w.-]+)/m)?.[1] ?? null;
}
var DBT_MACRO_MISSING = "a macro that isn't there yet";
var DBT_VALUE_FLAGS = new Set(["--args", "--vars", "--target", "-t", "--profile", "--profiles-dir", "--project-dir", "--target-path", "--log-path"]);
var DBT_MACROS_MAX_FILES = 2000;
var JINJA_MACRO = /\{%-?\s*macro\s+(\w+)\s*\([\s\S]*?\{%-?\s*endmacro\s*-?%\}/g;
var JINJA_TAG = /\{%[\s\S]*?%\}|\{\{[\s\S]*?\}\}/g;
var JINJA_STRING = /(["'])((?:\\.|(?!\1)[^\\])*)\1/g;
var DBT_ADAPTER_WRITE = /\badapter\.(?:drop_relation|drop_schema|truncate_relation)\b/;
var SQL_BUILT_DROP = /["']\s*drop\s*["']/i;
var DBT_DRY_RUN_ARG = /(?:^|[{,\s])["']?dry_run["']?\s*:\s*["']?true["']?\s*[,}]/i;
var DBT_FLAT_ARGS = /^\s*\{[^{}[\]$`]*\}\s*$/;
function dbtMacroNames(args) {
  const names = [];
  for (let i = args.indexOf("run-operation") + 1;i < args.length; i++) {
    const word = args[i];
    if (DBT_VALUE_FLAGS.has(word))
      i++;
    else if (/^[A-Za-z_][\w.]*$/.test(word))
      names.push(word.split(".").pop());
  }
  return names;
}
function dbtProjectMacros(cmd) {
  const env = cmd.env?.find((e) => e.startsWith("DBT_PROJECT_DIR="))?.slice("DBT_PROJECT_DIR=".length);
  const named = lastFlag(cmd.args, ["--project-dir"]) ?? env ?? process.env.DBT_PROJECT_DIR;
  const dirs = sqlPathCandidates(named ?? ".", cmd);
  if (dirs?.length !== 1)
    return null;
  let dir = dirs[0];
  while (!named && !existsSync2(join4(dir, "dbt_project.yml")) && dirname4(dir) !== dir)
    dir = dirname4(dir);
  if (!existsSync2(join4(dir, "dbt_project.yml")))
    return null;
  const project = readConfigFile(join4(dir, "dbt_project.yml")) ?? "";
  const block = /^macro-paths:[ \t]*(?:#.*)?\n((?:[ \t]+-[ \t]+.*\n?)+)/m.exec(project)?.[1];
  const paths = /^macro-paths:\s*\[(.*)\]\s*$/m.exec(project)?.[1]?.match(/[\w./-]+/g) ?? block?.split(`
`).map((l) => /^[ \t]+-[ \t]+['"]?([\w./-]+)['"]?[ \t]*(?:#.*)?$/.exec(l)?.[1]).filter((p) => !!p) ?? (/^macro-paths:/m.test(project) ? null : ["macros"]);
  if (!paths)
    return null;
  const pending = [...paths, "dbt_packages"].map((p) => join4(dir, p));
  const macros = [];
  for (let seen = 0;pending.length; seen++) {
    if (seen > DBT_MACROS_MAX_FILES)
      return null;
    const path = pending.pop();
    try {
      const st = statSync3(path);
      if (st.isDirectory())
        pending.push(...readdirSync(path).map((n) => join4(path, n)));
      else if (path.endsWith(".sql") && st.size <= SQL_FILE_MAX_BYTES)
        macros.push(...readFileSync3(path, "utf-8").match(JINJA_MACRO) ?? []);
    } catch {
      continue;
    }
  }
  return macros;
}
function macroSqlTexts(macro) {
  const tags = macro.match(JINJA_TAG) ?? [];
  const strings = tags.flatMap((tag) => [...tag.matchAll(JINJA_STRING)].map((m) => m[2]));
  return [macro.replace(/\{%[\s\S]*?%\}/g, " ; ").replace(/\{\{[\s\S]*?\}\}/g, "x"), ...strings];
}
function macroDevDatabases(cmd) {
  const scope = currentDevScope();
  const named = lastFlag(cmd.args, ["--project-dir"]) ?? process.env.DBT_PROJECT_DIR;
  const dirs = (sqlPathCandidates(".", cmd) ?? []).filter((d) => named !== undefined || dbtProjectRoot(d) !== null);
  const targets = dirs.map((d) => dbtTargetDatabase(cmd, d));
  const account = targets[0]?.account;
  if (!scope || !targets.length || account === undefined || targets.some((t) => t?.account === undefined || accountKey(t.account) !== accountKey(account)))
    return new Set;
  return devDatabasesOn(account);
}
function devDatabasesOn(account) {
  return new Set((currentDevScope()?.snowflake ?? []).filter((e) => account === undefined || [snowConnectionAccount(e.connection), ...e.dbtAccounts ?? []].some((a) => a !== null && accountKey(a) === accountKey(account))).flatMap((e) => e.databases.map((d) => d.toUpperCase())));
}
function dbtMacrosRead(cmd) {
  const names = dbtMacroNames(cmd.args);
  if (!names.length)
    return false;
  const line = cmd.script?.command ?? cmd.raw;
  const defined = new Set([...line.match(JINJA_MACRO) ?? [], ...dbtProjectMacros(cmd) ?? []].map((macro) => /^\{%-?\s*macro\s+(\w+)/.exec(macro)?.[1]).filter((n) => !!n));
  return names.every((n) => defined.has(n));
}
function dbtMacroReason(cmd) {
  const names = dbtMacroNames(cmd.args);
  if (!names.length)
    return null;
  const definition = new RegExp(`^\\{%-?\\s*macro\\s+(${names.join("|")})\\s*\\(`);
  const line = cmd.script?.command ?? cmd.raw;
  const project = dbtProjectMacros(cmd);
  const all = [...line.match(JINJA_MACRO) ?? [], ...project ?? []].map((macro) => macro.replace(/\{#[\s\S]*?#\}/g, " "));
  const byName = new Map;
  for (const macro of all) {
    const m = /^\{%-?\s*macro\s+(\w+)\s*\(/.exec(macro);
    if (m)
      byName.set(m[1], [...byName.get(m[1]) ?? [], macro]);
  }
  const named = all.filter((macro) => definition.test(macro));
  const seen = new Set(names);
  for (let i = 0;i < named.length && named.length <= DBT_MACROS_MAX_FILES; i++) {
    for (const call of named[i].matchAll(/\b(\w+)\s*\(/g)) {
      if (seen.has(call[1]) || !byName.has(call[1]))
        continue;
      seen.add(call[1]);
      named.push(...byName.get(call[1]));
    }
  }
  for (const macro of named) {
    const name = /^\{%-?\s*macro\s+(\w+)/.exec(macro)?.[1] ?? names[0];
    for (const text of macroSqlTexts(macro)) {
      const found = text.trim() ? findDestructiveSqlStatement(text) : null;
      if (found)
        return `dbt macro ${name} runs destructive SQL: ${found.statement}`;
      const egress = text.trim() ? egressIn(text) : null;
      if (egress && egress !== "unreadable")
        return `${SQL_EGRESS}: dbt macro ${name} sends data out (${egress.pattern}) \u2014 ${egress.statement}`;
      const dev = macroDevDatabases(cmd);
      const write = text.trim() ? writeStatements(text).find((w) => {
        const t = writeTarget(w.text);
        const needed = t?.kind === "schema" ? 2 : 3;
        return !t || t.kind === "database" || /^(?:task|alert|pipe)$/.test(t.kind) || t.parts.length !== needed || !dev.has(t.parts[0]);
      }) : undefined;
      if (write)
        return `dbt macro ${name} runs SQL that writes (${write.pattern}), ${SQL_WRITE}.`;
    }
    const adapter = DBT_ADAPTER_WRITE.exec(macro)?.[0];
    if (adapter)
      return `dbt macro ${name} calls ${adapter}.`;
    const [args = "", repeated] = flagValues(cmd.args, ["--args"]);
    const dryRun = !repeated && DBT_FLAT_ARGS.test(args) && args.match(/dry_run/gi)?.length === 1 && DBT_DRY_RUN_ARG.test(args);
    if (SQL_BUILT_DROP.test(macro) && !dryRun) {
      return `dbt macro ${name} builds DROP statements, and --args doesn't set dry_run true on the line.`;
    }
  }
  const others = (cmd.script?.links.size ?? 1) - (cmd.script?.cds.length ?? 0);
  return project && !named.length && others > 1 ? `dbt macro ${names[0]} is ${DBT_MACRO_MISSING}, so what it runs can't be checked.` : null;
}
function dbtStep(cmd, dir) {
  if (!cmd.args.some((a) => a === "--full-refresh" || a === "-f")) {
    const sub = dbtSubcommand(cmd.args) ?? "run";
    const saved = sub === "retry" && dir ? dbtSavedRun(cmd, dbtProjectDir(cmd, dir)) : null;
    const savedTarget = typeof saved?.target === "string" ? saved.target : undefined;
    const target = sub === "retry" ? savedTarget ?? (saved && dir ? defaultDbtTarget(dir, cmd, typeof saved.profile === "string" ? saved.profile : undefined) ?? undefined : undefined) : dbtTargetFlag(cmd.args) ?? (dir ? dbtTargetDatabase(cmd, dir)?.target : undefined) ?? defaultDbtTarget(dir, cmd) ?? undefined;
    const where = target ? `the dbt target ${code(target)}` : sub === "retry" ? "the dbt target of the saved run, which the guard could not read" : "the profile's default dbt target";
    if (saved?.full_refresh) {
      return {
        label: `Rerun the saved dbt ${saved.which ?? "run"} with --full-refresh on ${target ? `target ${target}` : "its saved target"}`,
        lines: [`If you approve: dbt retry reruns the failed nodes of the saved ${code(String(saved.which ?? "run"))} with --full-refresh, dropping and rebuilding each incremental model it reruns in ${where}. Rows that exist only from earlier incremental runs are lost.`],
        plain: { what: `Reruns the saved dbt ${saved.which ?? "run"} with --full-refresh, rebuilding models from scratch in ${where}`, loss: "rows that only earlier runs kept are lost for good" }
      };
    }
    const tests = sub === "test" ? "may store the failing rows of the tests it selects as tables (a test or the project can turn store_failures on)" : null;
    return {
      label: `Run dbt ${sub} on ${target ? `target ${target}` : "the profile's default target"}`,
      lines: [`If you approve: dbt ${sub} ${tests ?? "writes the models, seeds or snapshots it selects"} into ${where}, which the guard can't prove is dev.`],
      plain: { what: `Runs dbt ${sub}, writing into ${where}`, loss: "only Snowflake Time Travel can bring back what it overwrites, and only for a limited time" }
    };
  }
  const models = flagList(cmd.args, ["--select", "-s", "--models", "-m"]);
  const selector = flagValue(cmd.args, ["--selector"]);
  const runtime = models.some((m) => m.includes("$") || m.includes(FILLED));
  const what = selector ? `dbt models chosen by selector ${selector}` : runtime ? "dbt models chosen at run time" : models.length === 1 ? `dbt model ${models[0]}` : models.length > 1 ? `${models.length} dbt models` : "every dbt model in the project";
  const lines = [
    "If you approve: each selected incremental model (and seed) is dropped and rebuilt from source instead of updated in place. Rows that exist only from earlier incremental runs are lost."
  ];
  if (models.length > 1 && !runtime)
    lines.push(`Models: ${code(clip(models.join(", "), 400))}`);
  const target = dbtTargetFlag(cmd.args);
  const fallback = target ? null : defaultDbtTarget(dir, cmd);
  lines.push(`dbt target: ${target ? code(target) : fallback ? `${code(fallback)} (the profile's default; no \`--target\` given)` : "the profile's default (no `--target` given)"}`);
  const empty = cmd.args.includes("--empty");
  if (empty) {
    lines.push("\u26A0\uFE0F `--empty` is set: every model this run builds will have zero rows afterwards.");
  }
  const plainWhat = selector ? `the dbt models chosen by selector ${code(selector)}` : runtime ? "dbt models chosen when the command runs" : models.length === 1 ? `the dbt model ${code(models[0])}` : models.length > 1 ? `${models.length} dbt models` : "every dbt model in the project";
  const where = target ? `the dbt target ${code(target)}` : fallback ? `the dbt target ${code(fallback)}` : "the profile's default dbt target";
  return {
    label: `Rebuild ${what} from scratch (--full-refresh)`,
    lines,
    plain: {
      what: `Deletes and rebuilds ${plainWhat} from scratch in ${where}${empty ? ", leaving them empty" : ""}`,
      loss: "rows that only earlier runs kept are lost for good"
    }
  };
}
function gitPushStep(cmd) {
  const valueOpts = new Set(["-C", "-c", "--git-dir", "--work-tree", "--namespace", "--exec-path"]);
  let i = 0;
  let dir;
  while (i < cmd.args.length && cmd.args[i] !== "push") {
    if (cmd.args[i] === "-C")
      dir = cmd.args[i + 1];
    i += valueOpts.has(cmd.args[i]) ? 2 : 1;
  }
  const rest = cmd.args.slice(i + 1);
  const positional = [];
  const flags = new Set;
  let operandsOnly = false;
  for (const a of pushArgsWithoutValues(rest)) {
    if (a === "--" && !operandsOnly) {
      operandsOnly = true;
      continue;
    }
    if (operandsOnly || !a.startsWith("-"))
      positional.push(a);
    else if (a.startsWith("--"))
      flags.add(a.split("=")[0]);
    else
      for (const ch of a.slice(1)) {
        flags.add(`-${ch}`);
        if (GIT_PUSH_SHORT_VALUE_FLAGS.includes(ch))
          break;
      }
  }
  const remote = positional[0] ?? "the upstream remote";
  const refs = positional.slice(1);
  const remoteRef = (spec) => {
    const s = spec.replace(/^\+/, "");
    return s.includes(":") ? s.slice(s.indexOf(":") + 1) : s;
  };
  const refList = (xs) => xs.map(remoteRef).join(", ");
  if (flags.has("--mirror")) {
    return { dir, label: `Mirror-push every branch and tag to ${remote}`, lines: [
      `If you approve: every branch and tag on ${code(remote)} is made to match this clone. Remote branches and tags that don't exist here are deleted.`
    ], plain: {
      what: `Makes the shared copy ${code(remote)} match this one exactly, deleting branches and tags that exist only there`,
      loss: "work that exists only on those is lost for everyone"
    } };
  }
  if (flags.has("--prune")) {
    const scope = refs.length ? `matching ${code(refs.join(" "))}` : "covered by the push (branches, by default)";
    return { dir, label: `Delete remote refs on ${remote} that don't exist locally (--prune)`, lines: [
      `If you approve: every ref on ${code(remote)} ${scope} with no local counterpart is deleted. That can include tags when the refspec names them; pull requests from deleted branches close.`
    ], plain: {
      what: `Deletes the branches on the shared copy ${code(remote)} that this copy doesn't have`,
      loss: "work that exists only on them is lost for everyone, and their pull requests close"
    } };
  }
  const deleted = flags.has("--delete") || flags.has("-d") ? refs : refs.filter((r) => r.startsWith(":"));
  if (deleted.length) {
    return { dir, label: `Delete remote branch ${refList(deleted)} on ${remote}`, lines: [
      `If you approve: ${code(refList(deleted))} is deleted on ${code(remote)}. Pull requests from it close, and commits pushed only there are lost unless someone has a copy.`
    ], plain: {
      what: `Deletes the branch ${code(refList(deleted))} from the shared copy ${code(remote)}`,
      loss: "work saved only on it is lost unless someone has a copy, and its pull requests close"
    } };
  }
  const forceAll = flags.has("--force") || flags.has("-f");
  const forced = forceAll ? refs : refs.filter((r) => r.startsWith("+"));
  const which = flags.has("--all") || flags.has("--branches") ? "every local branch" : flags.has("--tags") ? "every tag" : forced.length ? code(refList(forced)) : "the current branch";
  const plainWhich = flags.has("--all") || flags.has("--branches") ? "every branch" : flags.has("--tags") ? "every tag" : forced.length ? `the branch ${code(refList(forced))}` : "the current branch";
  return { dir, label: `Force-push ${which.replace(/`/g, "")} to ${remote}`, lines: [
    `If you approve: ${which} on ${code(remote)} is overwritten with this local history. Commits on the remote that aren't in this copy are discarded for everyone.`
  ], plain: {
    what: `Overwrites the history of ${plainWhich} on the shared copy ${code(remote)} with this copy's`,
    loss: "work others saved there that this copy doesn't have is lost for everyone"
  } };
}
function parseGitClean(rest) {
  const out = { dryRun: false, help: false, ignored: false, onlyIgnored: false, dirs: false, excluded: [], paths: [] };
  for (let i = 0;i < rest.length; i++) {
    const a = rest[i];
    if (a === "--") {
      out.paths.push(...rest.slice(i + 1));
      break;
    }
    if (a.startsWith("--")) {
      const [name, value] = [a.slice(2).split("=")[0], a.includes("=") ? a.slice(a.indexOf("=") + 1) : undefined];
      if (name && "dry-run".startsWith(name))
        out.dryRun = true;
      else if (name.length > 3 && "no-dry-run".startsWith(name))
        out.dryRun = false;
      else if (name && "exclude".startsWith(name))
        out.excluded.push(value ?? rest[++i] ?? "");
      else if (name.length > 1 && "help".startsWith(name))
        out.help = true;
      continue;
    }
    if (!/^-[A-Za-z]/.test(a)) {
      out.paths.push(a);
      continue;
    }
    for (let k = 1;k < a.length; k++) {
      const letter = a[k];
      if (letter === "n")
        out.dryRun = true;
      else if (letter === "h")
        out.help = true;
      else if (letter === "x")
        out.ignored = true;
      else if (letter === "X")
        out.onlyIgnored = true;
      else if (letter === "d")
        out.dirs = true;
      else if (letter === "e") {
        out.excluded.push(k < a.length - 1 ? a.slice(k + 1) : rest[++i] ?? "");
        break;
      }
    }
  }
  out.excluded = out.excluded.filter(Boolean);
  return out;
}
function gitEffectiveDir(args, env = []) {
  let dir;
  let workTree = env.findLast((e) => e.startsWith("GIT_WORK_TREE="))?.slice("GIT_WORK_TREE=".length);
  for (let i = 0;i < gitSubcommandIndex(args); i++) {
    const a = args[i];
    if (a === "-C") {
      const next = args[++i] ?? "";
      dir = next.startsWith("/") || dir === undefined ? next : join4(dir, next);
    } else if (a === "--work-tree")
      workTree = args[++i];
    else if (a.startsWith("--work-tree="))
      workTree = a.slice("--work-tree=".length);
    else if (GIT_GLOBAL_VALUE_OPTS.has(a))
      i++;
  }
  return workTree !== undefined ? workTree.startsWith("/") || dir === undefined ? workTree : join4(dir, workTree) : dir;
}
function gitCleanStep(cmd) {
  const { ignored, onlyIgnored, dirs, excluded, paths } = parseGitClean(cmd.args.slice(gitSubcommandIndex(cmd.args) + 1));
  const what = onlyIgnored ? "ignored files" : ignored ? "untracked and ignored files" : "untracked files";
  const where = paths.length ? ` under ${paths.map(code).join(", ")}` : "";
  const lines = [
    `If you approve: all ${what}${dirs || paths.length ? " and directories" : ""}${where} are deleted, skipping the trash. They cannot be recovered.`
  ];
  if (ignored || onlyIgnored)
    lines.push("Ignored files include local secrets and data such as `.env`, caches and build output.");
  const last = new Map(excluded.map((p) => [p.replace(/^!/, ""), p.startsWith("!")]));
  const negated = [...last].filter(([, neg]) => neg).map(([p]) => p);
  const plain = [...last].filter(([, neg]) => !neg).map(([p]) => p);
  const kept = onlyIgnored ? negated : plain;
  const added = onlyIgnored ? plain : negated;
  if (kept.length)
    lines.push(`Kept: files matching ${kept.map(code).join(", ")}.`);
  if (added.length)
    lines.push(`Also deleted: files matching ${added.map(code).join(", ")}, which -e ${onlyIgnored ? "marks as ignored" : "un-ignores"}.`);
  const plainWhat = onlyIgnored ? "the files Git is set to ignore" : "every file not saved in Git";
  const plainNote = onlyIgnored ? ", which often hold secrets, local data and build output" : ignored ? ", including ignored files, which often hold secrets and local data" : "";
  return {
    dir: gitEffectiveDir(cmd.args, cmd.env),
    label: `Permanently delete ${what}${where.replace(/`/g, "")} (git clean)`,
    lines,
    plain: { what: `Permanently deletes ${plainWhat}${where}`, note: plainNote, loss: "they skip the trash and can't be recovered", inDir: true }
  };
}
function awsStep(cmd) {
  const [service, op, opIndex] = awsServiceAndOperation(cmd.args);
  const operands = cmd.args.slice(opIndex + 1).filter((a) => !a.startsWith("-"));
  const lines = [];
  let label = `AWS ${service} ${op}`;
  let plain;
  if (service === "s3" && op === "rm") {
    const recursive = cmd.args.includes("--recursive");
    label = `Delete S3 ${recursive ? "objects under" : "object"} ${operands[0] ?? ""}`.trim();
    lines.push(`If you approve: deletes ${recursive ? "everything under " : ""}${code(operands[0] ?? "?")}. S3 has no undo unless the bucket has versioning.`);
    plain = {
      what: `Deletes ${recursive ? "every file under" : "the file"} ${code(operands[0] ?? "?")} from Amazon S3 cloud storage`,
      loss: "it can't be recovered unless the bucket keeps old versions"
    };
  } else if (service === "s3" && op === "rb") {
    label = `Delete S3 bucket ${operands[0] ?? ""}`.trim();
    const force = cmd.args.includes("--force");
    lines.push(`If you approve: deletes the bucket ${code(operands[0] ?? "?")}${force ? " and every object in it" : ""}.`);
    plain = { what: `Deletes the Amazon S3 storage bucket ${code(operands[0] ?? "?")}${force ? " and every file in it" : ""}`, loss: "this can't be undone" };
  } else {
    const ids = [];
    cmd.args.forEach((a, k) => {
      if (!/^--[\w-]*(?:id|ids|name|names|arn|arns)$/.test(a))
        return;
      const values = [];
      for (let j = k + 1;j < cmd.args.length && !cmd.args[j].startsWith("-"); j++)
        values.push(cmd.args[j]);
      if (values.length)
        ids.push(`${a} ${values.join(" ")}`);
    });
    lines.push(`If you approve: runs ${code(op)} against AWS ${service}${ids.length ? ` for ${code(clip(ids.join(" "), 300))}` : ""}. AWS has no undo for delete and terminate calls.`);
    plain = { what: `Deletes or shuts down AWS ${service} resources (${code(op)})`, loss: "AWS can't undo a delete or terminate" };
  }
  const profile = flagValue(cmd.args, ["--profile"]);
  if (profile) {
    lines.push(`AWS profile: ${code(profile)}`);
    plain = { ...plain, what: `${plain.what} in the AWS account of profile ${code(profile)}` };
  }
  return { label, lines, plain };
}
var GENERIC_EFFECTS = {
  "terraform destroy": ["Destroys every resource this Terraform state manages.", "the resources and the data in them can't be brought back"],
  "terraform apply": ["Applies changes without showing the plan first; it can create, change or destroy infrastructure.", "anything it destroys can't be brought back"],
  "pulumi destroy": ["Destroys every resource in the stack.", "the resources and the data in them can't be brought back"],
  "cdk destroy": ["Destroys every resource in the stack.", "the resources and the data in them can't be brought back"],
  "kubectl delete": ["Deletes the named Kubernetes resources.", "data kept only inside them is lost"],
  "kubectl drain": ["Evicts every pod from the node and stops new ones landing there.", "running work is interrupted, though nothing is deleted and it can be reversed"],
  "kubectl cordon": ["Stops new pods being scheduled on the node.", "nothing is deleted, and it can be reversed"],
  "docker rm": ["Deletes the containers, with any data not stored in a volume.", "data not stored in a volume is lost"],
  "docker rmi": ["Deletes the images.", "they can usually be rebuilt or downloaded again"],
  "docker system": ["Deletes stopped containers, unused networks and dangling images.", "what it removes can't be recovered"],
  "docker volume": ["Deletes the volumes and the data in them.", "the data in them can't be recovered"],
  "helm uninstall": ["Removes the release and every Kubernetes resource it created.", "data kept only in those resources is lost"],
  "helm delete": ["Removes the release and every Kubernetes resource it created.", "data kept only in those resources is lost"],
  "gh repo": ["Permanently deletes the GitHub repository.", "its code, issues and pull requests can't be recovered"],
  "trash-rm": ["Permanently deletes every trashed item whose original path or file name matches the pattern in the step below: an absolute path matches every copy trashed from that path, a bare file name every item of that name, and a wildcard more.", "they skip any further recovery and can't be restored"],
  "trash-empty": ["Permanently deletes everything in the trash, or with a number of days, everything trashed longer ago than that.", "what it deletes can't be restored"],
  dd: ["Writes raw bytes to the output target; pointed at a disk, it overwrites it.", "whatever it overwrites can't be recovered"],
  pg_restore: ["Restores the dump into the PostgreSQL database named in the step below, which the guard can't prove is dev: it creates objects and loads rows.", "only a backup can undo it"],
  render: ["Changes the Render service, database or job named in the step below, which is not listed as dev, so treat it as production.", "some changes, such as a deleted database, can't be undone"]
};
function renderListing(cmd) {
  const listed = new Set(currentDevScope()?.render?.resources ?? []);
  const ids = [...new Set(renderResourceIds(cmd.args))];
  return { on: ids.filter((id) => listed.has(id)), off: ids.filter((id) => !listed.has(id)) };
}
var listedNames = (list) => `${list.map((id) => code(id)).join(", ")} ${list.length > 1 ? "are" : "is"}`;
function renderTargetClaim(cmd) {
  const { on, off } = renderListing(cmd);
  let target;
  if (cmd.name === "render") {
    const literal = renderLiteralArgs(cmd);
    const named = new Set(renderResourceIds(literal));
    target = renderProvenTarget({ ...cmd, args: literal }, (r) => named.has(r)) ?? renderDevRead(literal, named) ?? undefined;
  }
  if (!on.length || target !== undefined && RENDER_RESOURCE_ID_RE.test(target) && !on.includes(target))
    return { kind: "unlisted", on, off };
  const proven = target !== undefined && on.includes(target) && !cmd.args.some((a) => a.includes("\\")) && RENDER_UNDER_SAFE_WRAPPERS_RE.test(cmd.raw) && renderExpansionsAreSql(cmd) && !programCanDiffer(cmd);
  if (!proven)
    return { kind: "unproven", on, off };
  return { kind: off.length ? "mixed" : "dev", on, off };
}
function renderChangeEffect(cmd) {
  const [unlisted, loss] = GENERIC_EFFECTS.render;
  const { kind, on, off } = renderTargetClaim(cmd);
  const lead = "Changes the Render service, database or job named in the step below; treat it as production";
  switch (kind) {
    case "unlisted":
      return [unlisted, loss];
    case "unproven":
      return [`${lead}, since the guard can't confirm which resource the step reaches.`, loss];
    case "mixed":
      return [`${lead}: ${listedNames(off)} not listed as dev, though ${listedNames(on)}.`, loss];
    case "dev":
      return [`${lead}, since the guard can't confirm this form stays on ${on.map((id) => code(id)).join(", ")}, listed as dev.`, loss];
  }
}
function renderReadEffect(cmd, reason) {
  const { kind, on, off } = renderTargetClaim(cmd);
  const where = kind === "dev" ? " Its target is listed as dev." : kind === "mixed" ? ` Treat it as production: ${listedNames(off)} not listed as dev, though ${listedNames(on)}.` : kind === "unproven" ? " The guard can't confirm which resource it reads, so treat it as production." : on.length || off.length ? " Its target is not listed as dev, so treat it as production." : "";
  const why = reason.includes("interactive menu") ? "with no plain output (-o json, yaml or text) it can open an interactive menu that deploys" : "the guard can't account for every word on the line, so it can't rule out a different command";
  return [`Reads from Render. It is held because ${why}.${where}`, "approve it only if the step below is the read it looks like"];
}
function interpreterDbEffect(cmd, reason) {
  const fix = interpreterDbFix(interpreterOf(cmd)?.name ?? cmd.name);
  return [`Runs ${cmd.name} code that can reach a database. ${clip(reason.replace(` ${fix}`, ""), 400)}`, "what it writes may not be undoable"];
}
function genericStep(cmd, reason) {
  const verbs = cmd.args.filter((a) => /^[a-z][\w:-]*$/i.test(a)).slice(0, 2);
  const run = code([cmd.name, ...verbs].join(" "));
  const targets = flagValues(cmd.args, ["-target"]);
  const onDev = cmd.name === "render" && reason.startsWith(RENDER_DEV_HOLD);
  const beyond = onDev ? /: ((?:its SQL acts outside|it changes roles or objects)[\s\S]*?)\.?$/.exec(reason)?.[1] : undefined;
  const described = onDev ? [beyond ? `Runs SQL on the Render dev resource named in the step below, and ${beyond}.` : "Changes the Render dev resource named in the step below.", "some changes, such as a deleted database, can't be undone"] : cmd.name === "render" && reason.includes(RENDER_READ_HOLD) ? renderReadEffect(cmd, reason) : cmd.name === "render" && reason.startsWith(SQL_EGRESS) ? [`Sends data out of the Render database named in the step below: ${clip(reason.slice(SQL_EGRESS.length + 2), 400)}`, "data that has left the database can't be called back"] : cmd.name === "render" ? renderChangeEffect(cmd) : cmd.name === "pg_restore" && reason.startsWith("pg_restore --create") ? ["Creates the PostgreSQL database the archive names and restores the dump into it; the -d database in the step below is only where it connects first, so the archive chooses the database it writes.", "only a backup can undo it"] : cmd.name === "pg_restore" && reason.startsWith("pg_restore --clean --create") ? ["Drops and recreates the whole PostgreSQL database the archive names; the -d database in the step below is only where it connects first, and the archive chooses which database it replaces.", "everything in the replaced database is lost unless a backup has it"] : /code that reaches a database|names a database driver/.test(reason) ? interpreterDbEffect(cmd, reason) : cmd.name === "terraform" && targets.length ? [`Destroys or changes the targeted resources: ${code(clip(targets.join(", "), 300))}.`, "anything it destroys can't be brought back"] : GENERIC_EFFECTS[`${cmd.name} ${cmd.args[0] ?? ""}`] ?? GENERIC_EFFECTS[cmd.name] ?? (PLATFORM_DESTRUCTIVE[cmd.name] ? [`Deletes or shuts down the ${cmd.name} resource named in the step below.`, "this can't be undone"] : undefined);
  const plain = described ? { what: `Runs ${run}, which ${described[0].charAt(0).toLowerCase()}${described[0].slice(1)}`, loss: described[1] } : { what: `Runs ${run}, which the guard flags as able to delete or overwrite something`, loss: "it may not be possible to undo" };
  return { label: `Run ${[cmd.name, ...verbs].join(" ")}`, lines: [`If you approve: ${described?.[0] ?? reason}`], plain };
}
var DIRECTORY_CHANGERS = new Set(["cd", "pushd", "popd"]);
function directoriesAfter(dirs, change) {
  if (dirs === null || change.name === "popd")
    return null;
  const operands = change.args.filter((a) => a !== "--" && !/^-[LPe@]+$/.test(a));
  const target = operands[0];
  if (operands.length !== 1 || !target || /^[-+~]|[$`*?[]/.test(target))
    return null;
  return [...new Set([...dirs, ...dirs.map((d) => pathResolve2(d, target))])];
}
var bareLabel = (pattern) => pattern.replace(/^.*(?:\u2192|\bCTE-wrapped|\bEXPLAIN ANALYZE)\s+/, "");
var DROPS_A_RULE = String.raw`(?:CONSTRAINT|NOT\s+NULL|DEFAULT|UNIQUE|(?:PRIMARY|FOREIGN|CLUSTERING)\s+KEY|SEARCH\s+OPTIMIZATION|(?:ALL\s+)?ROW\s+ACCESS|(?:MASKING|AGGREGATION|PROJECTION|JOIN)\s+POLICY)\b`;
var ALTER_LOSES = new RegExp(String.raw`\bDROP\s+(?!${DROPS_A_RULE})|\bALTER\s+(?:COLUMN\s+)?(?:"[^"]*"|(?!(?:TABLE|COLUMN)\b)\S+)\s+(?:SET\s+DATA\s+)?TYPE\b|\b(?:UN)?SET\b[^;]*\b(?:MIN_)?DATA_RETENTION_TIME_IN_DAYS\b|\bDROP\b[^;,]*\bCASCADE\b`, "i");
var DROPS_A_GENERATOR = /\bALTER\s+(?:COLUMN\s+)?(?:"[^"]*"|\S+)\s+DROP\s+(?:EXPRESSION|IDENTITY)\b/gi;
var IS_CODE = String.raw`(?:INDEX|(?:SECURE\s+)?VIEW|TRIGGER|FUNCTION|PROCEDURE|ROUTINE)\b(?![^;]*\bCASCADE\b)`;
var DROPS = new RegExp(String.raw`\bDROP\s+(?!${IS_CODE})[\w"]`, "i");
var REPLACES = new RegExp(String.raw`\bCREATE\s+OR\s+(?:REPLACE|ALTER)\s+(?!(?:(?:LOCAL|GLOBAL)\s+)?TEMP(?:ORARY)?\s|(?:RECURSIVE\s+|CONSTRAINT\s+)?${IS_CODE})`, "i");
var targetOf = (st) => statementTarget(st.pattern, st.statement) ?? bodyTarget(st.text);
function fullNameParts(kind) {
  if (/^database$/i.test(kind))
    return 1;
  if (/^schema$/i.test(kind))
    return 2;
  return /\b(?:account|integration|warehouse|role|user|share|resource|monitor|compute|pool|volume|listing|connection|failover|replication|group)\b/i.test(kind) ? null : 3;
}
function destroysData({ pattern, skeleton }) {
  const label = bareLabel(pattern);
  if (/^(?:TRUNCATE|DELETE|UPDATE|INSERT OVERWRITE|REMOVE|RM)\b/.test(label))
    return true;
  if (/^DROP\b/.test(label))
    return DROPS.test(skeleton);
  if (/^(?:COPY|PUT)\b/.test(label))
    return /\b(?:PURGE|OVERWRITE)\s*=\s*TRUE\b/i.test(skeleton);
  if (/^MERGE\b/.test(label))
    return /\bWHEN\s+(?:MATCHED|NOT\s+MATCHED\s+BY\s+SOURCE)\b/i.test(skeleton);
  if (/^INSERT\b/.test(label))
    return /\bON\s+(?:CONFLICT\b[\s\S]*\bDO\s+UPDATE|DUPLICATE\s+KEY)\b/i.test(skeleton);
  if (/^CREATE\b/.test(label))
    return REPLACES.test(skeleton);
  return /^ALTER\b/.test(label) && !/^\s*ALTER\s+GROUP\b/i.test(skeleton) && ALTER_LOSES.test(skeleton.replace(DROPS_A_GENERATOR, " "));
}
var LOGIN_PROPERTY = /\b(?:RSA_PUBLIC_KEY\w*|PASSWORD|ACCESS\s+TOKEN|PAT|DISABLED(?!\s*=\s*TRUE\b)|MINS_TO_UNLOCK|DAYS_TO_EXPIRY|VALID\s+UNTIL|LOGIN|SUPERUSER|CREATEROLE|CREATEDB|REPLICATION|BYPASSRLS|IN\s+(?:ROLE|GROUP)|ADD\s+USER)\b/i;
var ROUTINE_NAME = String.raw`((?:"[^"]+"|[\w$]+)(?:\.(?:"[^"]+"|[\w$]+))*)`;
var STARTS = new RegExp(String.raw`^\s*(?:CALL|EXECUTE\s+TASK)\s+(?!IDENTIFIER\s*\()${ROUTINE_NAME}`, "i");
var WRITES_PROCEDURE = new RegExp(String.raw`^\s*CREATE\s+(?:OR\s+REPLACE\s+)?(?:(?:SECURE|TEMP|TEMPORARY)\s+)*PROCEDURE\s+${ROUTINE_NAME}\s*\(`, "i");
function runsUnseen({ pattern, text, skeleton }, parts) {
  const label = bareLabel(pattern);
  if (!/^CALL\b/.test(label) && !(/^EXECUTE\b/.test(label) && /\bEXECUTE\s+TASK\b/i.test(skeleton)))
    return false;
  const name = STARTS.exec(text)?.[1].toUpperCase();
  return name === undefined || !parts.some((p) => WRITES_PROCEDURE.exec(p.original)?.[1].toUpperCase() === name && !/\bLANGUAGE\s+(?!SQL\b|PLPGSQL\b)/i.test(p.skeleton));
}
function givesAccess({ pattern, skeleton }) {
  const label = bareLabel(pattern);
  if (/^\s*REVOKE\b/i.test(skeleton))
    return false;
  if (/\bALTER\s+SECRET\b/i.test(skeleton))
    return true;
  if (/^(?:GRANT|REASSIGN OWNED|DISABLE ROW LEVEL|NO FORCE ROW LEVEL|DROP ROW SECURITY POLICY|DROP POLICY|ALTER POLICY|CREATE POLICY)\b/.test(label))
    return true;
  if (/^ALTER\b/.test(label) && /\bDROP\s+(?:ALL\s+)?ROW\s+ACCESS\s+POLIC(?:Y|IES)\b/i.test(skeleton))
    return true;
  if (/^ALTER\b/.test(label) && /\bOWNER\s+TO\b|\bDEFAULT\s+PRIVILEGES\b[\s\S]*\bGRANT\b/i.test(skeleton))
    return true;
  if (/^ALTER \.\.\. (?:UNSET|SET) POLICY\b/.test(label))
    return true;
  if (/\bCREATE\s+(?:OR\s+REPLACE\s+)?USER\b(?!\s+MAPPING)/i.test(skeleton) || /\bALTER\s+(?:API\s+|SECURITY\s+)?INTEGRATION\b[\s\S]*\bROLES?_LIST\b/i.test(skeleton))
    return true;
  return /\b(?:CREATE|ALTER)\s+(?:OR\s+REPLACE\s+)?(?:USER|ROLE|GROUP)\b/i.test(skeleton) && LOGIN_PROPERTY.test(skeleton);
}
var REACHES_OTHERS = new Set(["a share", "a grant to a share", "a reader account", "replication to another account", "a listing", "an email or notification"]);
function rolledBack(sql) {
  const bare = stripSqlLiteralsAndComments(sql);
  return /^(?:[\s;]|\\(?:set|timing|echo|pset)\b[^\n]*\n)*(?:BEGIN|START\s+TRANSACTION)\b[^;]*;[\s\S]*;\s*ROLLBACK\s*;?\s*$/i.test(bare) && (bare.match(/(?:^|;)\s*(?:COMMIT|END|PREPARE\s+TRANSACTION|ABORT|ROLLBACK)\b(?!\s+(?:\w+\s+)?TO\b)/gi) ?? []).length === 1;
}
function temporaryTables(sql, postgres) {
  if (/\b(?:RENAME|SWAP|SEARCH_PATH|SET_CONFIG|EXECUTE)\b|\bUSE\s+(?!(?:ROLE|WAREHOUSE|SECONDARY)\b)|\bSET\s+SCHEMA\b|(?:^|;)\s*DO\b/i.test(stripSqlLiteralsAndComments(sql)))
    return new Set;
  const there = new Set;
  const untilCommit = new Set;
  const elsewhere = new Set([...sql.matchAll(/"([^"]+)"/g)].map((m) => m[1].toUpperCase()));
  const created = new Set;
  let transaction = false;
  for (const part of stripSqlLiteralsAndComments(sql).toUpperCase().split(";")) {
    const make = /^\s*(?:BEGIN\s+)?CREATE\s+(?:OR\s+REPLACE\s+)?(?:(?:LOCAL|GLOBAL)\s+)?TEMP(?:ORARY)?\s+TABLE\s+(IF\s+NOT\s+EXISTS\s+)?([\w$.]+)/.exec(part);
    const name = make && (postgres || !make[1]) ? make[2] : undefined;
    for (const word of part.match(/[\w$]+(?:\.[\w$]+)*/g) ?? [])
      if (word !== name && !there.has(word))
        elsewhere.add(word);
    if (/^\s*(?:BEGIN|START\s+TRANSACTION)\b/.test(part))
      transaction = true;
    else if (/^\s*(?:ROLLBACK|ABORT|DISCARD)\b/.test(part))
      there.clear();
    if (/^\s*(?:COMMIT|END|ROLLBACK|ABORT)\b/.test(part)) {
      transaction = false;
      for (const gone of untilCommit)
        there.delete(gone);
      untilCommit.clear();
    }
    const dropped = /^\s*DROP\s+TABLE\s+(?:IF\s+EXISTS\s+)?([\w$.]+)/.exec(part)?.[1];
    if (dropped)
      there.delete(dropped);
    const passing = /\bON\s+COMMIT\s+DROP\b/.test(part);
    if (name === undefined || passing && !transaction)
      continue;
    there.add(name);
    created.add(name);
    if (passing)
      untilCommit.add(name);
  }
  return new Set([...created].filter((name) => !elsewhere.has(name)));
}
function sqlHold(sql, postgres, onDev = () => false, session = sql) {
  if (/^[\w./~-]+$/.test(sql))
    return null;
  const parts = sqlStatements(sql, true, sqlSkeleton(sql, false, postgres));
  const definition = /^\s*(?:CREATE|DROP|ALTER|COMMENT|GRANT|REVOKE)\b/i;
  const called = new Set(parts.filter((p) => !definition.test(p.skeleton)).flatMap((p) => p.skeleton.match(/(?<![\w$])[\w$]+(?="?\s*\()/g) ?? []).map((n) => n.toUpperCase()));
  const defines = (s) => {
    const name = /^\s*CREATE\s+(?:OR\s+(?:REPLACE|ALTER)\s+)?(?:(?:SECURE|TEMP|TEMPORARY)\s+)*(?:FUNCTION|PROCEDURE)\s+(?:IF\s+NOT\s+EXISTS\s+)?(?:[\w$"]+\.)*"?([\w$]+)/i.exec(s.skeleton)?.[1];
    return name !== undefined && !called.has(name.toUpperCase());
  };
  const runs = parts.some(defines) ? parts.filter((s) => !defines(s)).map((s) => s.original).join(`;
`) : sql;
  if (postgres && session !== null && rolledBack(runs))
    return null;
  const statements = [...destructiveStatements(runs, 0, true, false, postgres), ...writeStatements(runs)];
  const losing = statements.filter((st) => (destroysData(st) || givesAccess(st) || runsUnseen(st, parts)) && !onDev(st));
  const temporary = losing.length && session !== null ? temporaryTables(session, postgres) : new Set;
  if (losing.some((st) => {
    const target = bodyTarget(st.text);
    return target?.kind !== "table" || !temporary.has(target.parts.join("."));
  }))
    return "approve";
  if (parts.some((p) => {
    const egress = egressIn(p.original);
    return egress && egress !== "unreadable" && REACHES_OTHERS.has(egress.pattern);
  }))
    return "approve";
  return statements.some((st) => PG_UNREADABLE_LABELS.has(bareLabel(st.pattern))) ? "unread" : null;
}
var strictest = (holds) => holds.includes("approve") ? "approve" : holds.includes("unread") ? "unread" : null;
function snowConnectionOf(cmd) {
  const name = cmd.args.flatMap((a, i) => a === "-c" || a === "--connection" ? cmd.args[i + 1] ?? [] : a.startsWith("--connection=") ? a.slice(13) : /^-c./.test(a) ? a.slice(2) : []).pop();
  return name !== undefined && SNOWFLAKE_NAME_RE.test(name) ? name : null;
}
function readLoginHint(cmd) {
  const connection = cmd.name === "snow" ? snowConnectionOf(cmd) : null;
  const account = connection === null ? undefined : snowConnectionSection(connection)?.account;
  const dev = account === undefined ? undefined : currentDevScope()?.snowflake.find((e) => e.login && e.connection !== connection && snowConnectionSection(e.connection)?.account === account && trustedDevLogin(snowConnectionSection(e.connection), snowConnectionsFile(), e.login));
  return dev ? ` If it only reads, try -c ${dev.connection}: SQL on that login isn't checked.` : "";
}
var SNOW_LOGIN_VARIABLE = /^(?:HOME|XDG_CONFIG_HOME|SNOWFLAKE_\w*)$/;
var MOVES_SESSION = String.raw`\b(?:(?:USE|CREATE)\s+(?:TRANSIENT\s+)?(?:DATABASE\s+("[^"]+"|[\w$]+)|SCHEMA\s+("[^"]+"|[\w$]+)\s*\.)|USE\s+(?!(?:DATABASE|SCHEMA|ROLE|WAREHOUSE|SECONDARY)\b)("[^"]+"|[\w$]+))`;
function sessionDatabases(sql, configured) {
  const moves = [...sqlSkeleton(sql, false, false, true).skeleton.matchAll(new RegExp(MOVES_SESSION, "gi"))];
  const segments = stripSqlLiteralsAndComments(sql).split(";");
  const moved = segments.findIndex((s) => new RegExp(String.raw`^\s*(?:BEGIN\s+)?${MOVES_SESSION}`, "i").test(s));
  const left = moved >= 0 && !segments.slice(0, moved).some((s) => /\b(?:DROP|DELETE|TRUNCATE|UPDATE|MERGE|REPLACE|OVERWRITE|PURGE|REMOVE|RM|ALTER|GRANT)\b/i.test(s));
  return [...moves.map((m) => snowObjectParts(m[1] ?? m[2] ?? m[3])?.[0] ?? ""), ...left ? [] : [configured]];
}
function snowHold(cmd) {
  const connection = snowConnectionOf(cmd);
  const itself = !/\s--config-file\b/.test(cmd.raw) && !cmd.args.some((a) => /^(?:-x$|--(?:temporary-connection|account|user|username|host|config-file|private-key|token|password|authenticator))/.test(a)) && !(cmd.env ?? []).some((e) => SNOW_LOGIN_VARIABLE.test(e.split("=")[0])) && !/(?:^|[;&\n])\s*HOME=/.test(cmd.script?.command ?? "") && !exportsOnLine(cmd, SNOW_LOGIN_VARIABLE) && !Object.keys(process.env).some((k) => k.toUpperCase().startsWith("SNOWFLAKE_"));
  const entry = itself ? currentDevScope()?.snowflake.find((e) => e.connection === connection) : undefined;
  if (entry?.login && trustedDevLogin(snowConnectionSection(entry.connection), snowConnectionsFile(), entry.login))
    return null;
  const allowed = new Set(entry?.databases.map((d) => d.toUpperCase()));
  const configured = lastFlag(cmd.args, ["--database", "--dbname"]) ?? (connection === null ? undefined : snowConnectionSection(connection)?.database);
  const session = typeof configured === "string" ? configured.toUpperCase() : "";
  const inDev = (kind, name, databases = [session]) => {
    const parts = fullNameParts(kind);
    return parts !== null && !!name?.length && (name.length >= parts ? allowed.has(name[0]) : databases.every((d) => allowed.has(d)));
  };
  if (cmd.args[0] !== "sql") {
    const [group = "", verb, kind = ""] = cmd.args;
    if (group.startsWith("-") || /^(?:stage|git)$/.test(group) && verb === "execute")
      return "unread";
    if (!/^(?:drop|remove)$/.test(verb))
      return null;
    const object = group === "object";
    if (object && /^(?:view|function|procedure)$/.test(kind))
      return null;
    const [name, ...rest] = cmd.args.slice(object ? 3 : 2).filter((a, i, words) => !a.startsWith("-") && !words[i - 1]?.startsWith("-"));
    const known = name !== undefined && (!rest.length || verb === "remove");
    return known && inDev(object ? kind : "stage", snowObjectParts(name.replace(/^@/, "").split("/")[0])) ? null : "approve";
  }
  const input = sqlInputFor(cmd);
  const unread = Boolean(input.unreadable) || input.templatedInclude !== null || unreadSqlExpansion(cmd) !== null || input.texts.some((t) => unfilledSnowTemplate(t, cmd) || /!(?:source|load)\s+\w+:\/\//i.test(t));
  const all = input.texts.join(`;
`);
  const databases = /\b(?:USE|CREATE)\b/i.test(all) ? sessionDatabases(all, session) : [session];
  const onDev = (st) => {
    const verb = bareLabel(st.pattern);
    const text = sqlSkeleton(st.text, false, false, true).skeleton;
    if (/^(?:COPY|PUT|REMOVE|RM)\b/.test(verb)) {
      const load = verb.startsWith("COPY") && !/^COPY\s+INTO\s+'?@/i.test(text);
      const stage = /(?:\s|\()'?@((?:"[^"]+"|[\w$]+)(?:\.(?:"[^"]+"|[\w$]+))*)/.exec(load ? text.replace(/^[\s\S]*?\bFROM\b/i, "") : text);
      return !!stage && inDev("stage", snowObjectParts(stage[1]), databases);
    }
    if (/^(?:CALL|EXECUTE)\b/.test(verb)) {
      const name = STARTS.exec(text)?.[1];
      return !!name && inDev("procedure", snowObjectParts(name), databases);
    }
    if (/^GRANT\b/.test(verb)) {
      const object = /\bON\s+(?:(?:ALL|FUTURE)\s+(?:TABLES|VIEWS|SCHEMAS)\s+IN\s+(DATABASE|SCHEMA)|(TABLE|VIEW|SCHEMA))\s+((?:"[^"]+"|[\w$]+)(?:\.(?:"[^"]+"|[\w$]+))*)\s+TO\b/i.exec(text);
      return !!object && inDev(object[1] ?? object[2], snowObjectParts(object[3]), databases);
    }
    const target = targetOf(st);
    return !!target && inDev(target.kind, target.parts, databases);
  };
  const misread = (r) => !destructiveStatements(r.text).length && (r.exact ? findDestructiveSqlStatement(r.text, 0, false, true) : destructiveKeywordAnywhere(r.text)) !== null;
  const readings = sqlReadings(cmd, input.texts).map((r) => ({ ...r, text: r.text.replace(/;>/g, ";") }));
  const scheduled = readings.flatMap((r) => r.text.split(/(?=(?:^|;)\s*(?:CREATE|ALTER)\s+(?:OR\s+REPLACE\s+)?(?:TASK|ALERT)\b)/i)).filter((s) => /^[\s;]*(?:CREATE|ALTER)\s+(?:OR\s+REPLACE\s+)?(?:TASK|ALERT)\b/i.test(s)).flatMap((s) => /\b(?:AS|THEN|ACTION)\s+([\s\S]+)/i.exec(s)?.[1] ?? []);
  return strictest([
    unread ? "unread" : null,
    ...readings.map((r) => sqlHold(r.text, false, onDev, all) ?? (misread(r) ? "unread" : null)),
    ...scheduled.map((body) => sqlHold(body, false, onDev))
  ]);
}
var LOCAL_SERVER = /^(?:localhost|127\.0\.0\.1|\[?::1\]?|\/.*)?$/;
var PG_OTHER_VALUE = /^(?:-[A-Za-z0-9]*[cfvoLPFRTUpjntN]|--(?:command|file|set|variable|output|log-file|pset|username|port|jobs|schema|table))$/;
function pgServers(cmd, args = cmd.args) {
  const servers = [];
  let readable = true;
  const read = (value, host) => {
    const text = value.replace(/^(\w+:\/\/)[^/?#]*@/, "$1");
    if (/[$`]/.test(text))
      readable = false;
    const url = /^\w+:\/\/([^/?#]*)/.exec(text)?.[1];
    const named = [...text.matchAll(/(?:^|[\s?&])host(?:addr)?\s*=\s*'?([^\s'&]+)/g)].map((m) => m[1]);
    servers.push(...(url !== undefined ? [url] : named.length || !host ? [] : [text]).concat(named).flatMap((h) => h.split(",")).map((h) => h.replace(/:\d+$/, "")));
  };
  for (const m of (cmd.script?.command ?? cmd.raw).matchAll(/\bPG(HOST|HOSTADDR|SERVICE|SERVICEFILE)=(["']?)([^\s;"']+)\2/g)) {
    if (m[1].startsWith("SERVICE"))
      readable = false;
    else
      read(m[3], true);
  }
  for (let i = 0;i < args.length; i++) {
    const a = args[i];
    if (PG_OTHER_VALUE.test(a)) {
      i++;
      continue;
    }
    const host = /^(?:-[A-Za-z0-9]*h|--host=?)(.*)$/.exec(a);
    if (host)
      read(host[1] || (args[++i] ?? ""), true);
    else if (!a.startsWith("-"))
      read(a, false);
    else if (/^(?:-d.|--(?:dbname|maintenance-db)=)/.test(a))
      read(a.replace(/^(?:-d|--[\w-]+=)/, ""), false);
  }
  return readable ? servers : null;
}
function onlyListedRender(cmd) {
  const listed = new Set(currentDevScope()?.render?.resources ?? []);
  const sql = cmd.name === "psql" ? sqlInputFor(cmd).texts : renderPsqlTexts(cmd) ?? [];
  const onListed = (servers) => !!servers && servers.every((s) => LOCAL_SERVER.test(s) || isListedPgHost(s, [...listed]));
  if (sql.some((t) => /\\c(?:onnect)?(?![a-z])/.test(t)))
    return false;
  if (cmd.name === "render") {
    const tail = cmd.args.indexOf("--");
    const own = tail < 0 ? cmd.args : cmd.args.slice(0, tail);
    const shell = renderPsqlTexts(cmd) !== null;
    const operands = shell ? own.filter((a, i) => !a.startsWith("-") && a !== "psql" && !/^(?:-[co]|--(?:command|output))$/.test(own[i - 1] ?? "")) : renderShape(own)?.operands ?? [];
    const beyond = tail < 0 ? [] : pgServers(cmd, cmd.args.slice(tail + 1));
    return operands.length > 0 && operands.every((o) => listed.has(o)) && !!beyond?.every((s) => LOCAL_SERVER.test(s));
  }
  if (cmd.name === "psql" || cmd.name === "dropdb" || cmd.name === "pg_restore") {
    const servers = pgServers(cmd);
    return onListed(servers) && servers.some((s) => !LOCAL_SERVER.test(s)) && !LIBPQ_REDIRECT_ENV.some((k) => LIVE_LOCAL_PG_HOST.env[k] !== undefined);
  }
  const ids = renderResourceIds(cmd.args);
  return ids.length > 0 && ids.every((id) => listed.has(id));
}
var LEAVES_SESSION = /\\(?!(?:set|unset|timing|echo|qecho|warn|pset|copy|conninfo|d[a-zA-Z]*|[atxlzq])(?![\w])|\\)/;
function serverHold(cmd) {
  if (cmd.name === "dropdb" || cmd.name === "createuser" || cmd.name === "dropuser")
    return "approve";
  if (cmd.name === "pg_restore")
    return cmd.args.includes("--clean") || cmd.args.some((a) => /^-[a-zA-Z]*c/.test(a)) ? "approve" : null;
  const input = cmd.name === "render" ? null : sqlInputFor(cmd);
  if (!input && cmd.args.some((a) => a === "--help" || a === "-h"))
    return null;
  const texts = input ? [...input.texts, ...psqlVariableValues(cmd, input.texts)].flatMap(psqlStatementTexts) : renderPsqlTexts(cmd) ?? [];
  if (texts.some((t) => /^[ \t]*\\password\b|\blo_unlink\b/m.test(t)))
    return "approve";
  const unread = texts.some((t) => /\\gexec\b/.test(t)) || (input ? Boolean(input.unreadable) || unreadSqlExpansion(cmd) !== null : !texts.length || cmd.args.some((a) => /^(?:-f|--file)/.test(a)) || texts.some((t) => /\\!/.test(t)) || (writtenArgs(cmd) ?? cmd.args).some((w) => /[$`]/.test(shellExpandable(w))));
  const oneSession = !(input?.texts ?? texts).some((t) => LEAVES_SESSION.test(stripSqlLiteralsAndComments(t)));
  const hold = strictest([unread ? "unread" : null, ...texts.map((t) => sqlHold(t, cmd.name === "psql" || cmd.name === "render", undefined, oneSession ? t : null))]);
  return hold === "unread" && input && pgServers(cmd)?.every((s) => LOCAL_SERVER.test(s)) && !process.env.PGHOST ? null : hold;
}
var REMOTE_SERVER = /(?<![\w.-])([\w.-]{1,253}\.(?:supabase\.(?:co|com)|render\.com|neon\.tech|rds\.amazonaws\.com))\b|\b(?:postgres(?:ql)?|mysql)(?:\+\w+)?:\/\/(?:[^\s'"\/@]*@)?([\w.-]+\.[a-z]\w+)|\bhost['"]?\s*[=:]\s*['"]?([\w-][\w.-]*\.[a-z]\w+)/gi;
function namesProductionVariable(text) {
  return (text.match(/(?<!\w)[A-Z0-9_]{4,80}(?!\w)/g) ?? []).some((w) => /(?:^|_)PROD(?:UCTION)?(?:_|$)/.test(w) && /URL|URI|DSN|PG|POSTGRES|DATABASE|DB|HOST|CONN/.test(w));
}
function codeHold(cmd) {
  const { code, sql } = interpreterSql(cmd) ?? { code: "", sql: [] };
  const scope = currentDevScope();
  const line = cmd.script?.command ?? cmd.raw;
  const named = [code, cmd.raw, ...cmd.env ?? [], ...[...line.matchAll(/(?:^|[\s;&])(?:export\s+)?\w+=\S+/g)].map((m) => m[0])].join(`
`);
  const connections = [...named.matchAll(/(?:\s-c|['"]-c|--connection|\bconnection(?:_name)?)\W{1,6}([\w.-]+)/g)].map((m) => m[1]).filter((c) => snowConnectionSection(c) !== null && !scope?.snowflake.find((e) => e.connection === c)?.login);
  const listed = new Set(scope?.render?.resources ?? []);
  const hosts = [...named.matchAll(REMOTE_SERVER)].map((m) => m[1] ?? m[2] ?? m[3]).filter((h) => !isListedPgHost(h, [...listed]) && !/\.(?:local|internal|localhost|test)$/i.test(h));
  if (!connections.length && !hosts.length && !namesProductionVariable(named))
    return null;
  const dev = new Set(scope?.snowflake.flatMap((e) => e.databases.map((d) => d.toUpperCase())));
  const onDev = (st) => {
    const target = targetOf(st);
    return destroysData(st) && (target ? dev.has(target.parts[0]) : !/^EXPLAIN\b/.test(st.pattern));
  };
  return sql.some((s) => SQL_STATEMENT_SHAPE.test(s.body) && sqlHold(s.body, !connections.length, onDev) === "approve") ? "approve" : null;
}
function dbtHold(cmd, reason, dirs) {
  const command = dbtSubcommand(cmd.args) ?? "";
  const login = dbtDevLogin(cmd);
  const placed = lastFlag(cmd.args, ["--project-dir"]) ?? process.env.DBT_PROJECT_DIR;
  const targets = (dirs ?? []).filter((d) => placed ? existsSync2(join4(dbtProjectDir(cmd, d), "dbt_project.yml")) : dbtProjectRoot(d) !== null).map((d) => dbtTargetDatabase(cmd, d));
  const onDev = (t) => t !== null && devDatabasesOn(t.account).has(t.database);
  const allDev = targets.length > 0 && targets.every(onDev);
  if (command === "retry" || /^(?:run|build|seed|snapshot|clone)$/.test(command) && (cmd.args.some((a) => a === "--full-refresh" || a === "-f") || (cmd.env ?? []).some((v) => /^DBT_(?:ENGINE_)?FULL_REFRESH=/.test(v)))) {
    return login?.pinned || login?.meant || allDev ? null : "approve";
  }
  if (login)
    return null;
  const dev = new Set(targets.flatMap((t) => [...devDatabasesOn(t?.account)]));
  const named = () => dbtTargetFlag(cmd.args) ?? /\bDBT_TARGET=["']?([\w-]+)/.exec([...cmd.env ?? [], cmd.script?.command ?? ""].join(`
`))?.[1] ?? process.env.DBT_TARGET ?? (dirs ?? []).map((d) => /^\s*target:\s*(\S+)/m.exec(readConfigFile(dbtProfilesFile(cmd, d)) ?? "")?.[1]).find(Boolean) ?? "";
  const found = /runs destructive SQL: ([\s\S]*)$/.exec(reason)?.[1];
  const staysOnDev = (st) => {
    const target = targetOf(st);
    const parts = target && fullNameParts(target.kind);
    return !target || parts !== null && (target.parts.length < parts || dev.has(target.parts[0]));
  };
  if (allDev)
    return found !== undefined && sqlHold(found, false, staysOnDev) === "approve" ? "approve" : null;
  if (targets.length < 2 && !targets.some((t) => t !== null) && !/prod/i.test(named()))
    return null;
  if (command !== "run-operation")
    return /^(?:run|build|clone)$/.test(command) ? "approve" : null;
  return found !== undefined && sqlHold(found, false) === "approve" || /runs SQL that writes \((?:GRANT|CALL|EXECUTE)\b|builds DROP statements|calls adapter\.(?:drop|truncate)/.test(reason) ? "approve" : reason.includes(DBT_MACRO_MISSING) ? "unread" : null;
}
var DESTROYS = /\bDestructive (?!(?:DuckDB|SQLite) SQL)|(?:Pulumi|CDK) destroy|permanently deletes|names a disk device|--force rewrites remote history|--mirror force-updates/;
var KUBECTL_VERB = /^(?:annotate|api-resources|api-versions|apply|attach|auth|autoscale|certificate|cluster-info|completion|config|cordon|cp|create|debug|delete|describe|diff|drain|edit|events|exec|explain|expose|get|kustomize|label|logs|options|patch|plugin|port-forward|proxy|replace|rollout|run|scale|set|taint|top|uncordon|version|wait)$/;
function kubectlDeletes(args) {
  const own = args.includes("--") ? args.slice(0, args.indexOf("--")) : args;
  const verbs = own.flatMap((a, i) => KUBECTL_VERB.test(a) ? [i] : []);
  const at = [verbs[0], verbs.find((i) => !own[i - 1]?.startsWith("-"))].find((i) => i !== undefined && own[i] === "delete");
  return at === undefined ? null : own.slice(at + 1);
}
function losesNothing(cmd) {
  if (cmd.args.some((a) => /^--dry-?run(?:=(?:client|server|true))?$/.test(a)))
    return true;
  if (cmd.name === "kubectl") {
    const rest = kubectlDeletes(cmd.args) ?? [];
    const [first = "", ...others] = rest.join(" ").replace(/^(?:(?:-n|--namespace|-l|--selector) \S+ |--[\w-]+=\S+ |--(?:force|now) )+/, "").split(" ");
    const kinds = [...first.split("/")[0].split(","), ...others.filter((o) => o.includes("/") && !o.startsWith("-")).map((o) => o.split("/")[0])];
    return kinds.every((k) => /^(?:deployments?(?:\.apps)?|deploy|(?:replica|daemon)sets?(?:\.apps)?|rs|ds|pods?|po)$/.test(k)) && !rest.some((a) => /^--all(?:=true)?$/.test(a) || a.split(/[,/]/).some((w) => /^(?:pvc|pv|persistentvolume(?:claim)?s?|ns|namespaces?)$/.test(w)));
  }
  if (cmd.name === "docker")
    return cmd.args[0] !== "volume" && !cmd.args.some((a) => /^(?:--volumes|-[a-z]*v[a-z]*)$/.test(a));
  if (cmd.name === "cf" || cmd.name === "cloudflare")
    return /^(?:purge-cache|invalidate|revoke[\w-]*)$/.test(cmd.args.find((a) => CF_DESTRUCTIVE_VERB.test(a)) ?? "");
  const push = cmd.name === "git" && cmd.args[gitSubcommandIndex(cmd.args)] === "push" ? pushArgsWithoutValues(cmd.args.slice(gitSubcommandIndex(cmd.args) + 1)) : [];
  return hasShortFlag(push, "n", GIT_PUSH_SHORT_VALUE_FLAGS);
}
function holdOf(cmd, reason, dirs, runtime = false) {
  if (clientProgramGate(cmd) !== null)
    return "approve";
  if (!runtime && onlyListedRender(cmd) && renderDevPsqlFix(cmd) === null)
    return null;
  if (cmd.name === "snow")
    return snowHold(cmd);
  if (cmd.name === "psql" || cmd.name === "dropdb" || cmd.name === "pg_restore" || cmd.name === "createuser" || cmd.name === "dropuser" || cmd.name === "mysql" || cmd.name === "duckdb" && cmd.args.some((a) => a.startsWith("md:")) || renderPsqlTexts(cmd)) {
    return serverHold(cmd) ?? (runtime ? "unread" : null);
  }
  const dbt = dbtCommandOf(cmd);
  if (dbt)
    return dbtHold(dbt, reason, dirs);
  if (interpreterOf(cmd))
    return codeHold(cmd);
  if (cmd.name === "render")
    return cmd.args.includes("delete") || cmd.args.includes("create") && cmd.args.some((a) => /^(?:services|postgres|pg|keyvalues|kv)$/.test(a)) ? "approve" : null;
  if (cmd.name === "trash-rm" && !cmd.args.some((a) => !a.startsWith("-")))
    return null;
  if (cmd.name === "supabase")
    return cmd.args[0] === "db" && !cmd.args.some((a) => /^--(?:linked|db-url)/.test(a)) ? null : "approve";
  if (losesNothing(cmd))
    return null;
  if (cmd.name === "git" && /remote ref \(/.test(reason))
    return cmd.args.some((a) => /^\+./.test(a)) ? "approve" : null;
  return DESTROYS.test(reason) ? "approve" : null;
}
function recoverableFix(cmd, reason) {
  if (/\bgit clean permanently/.test(reason))
    return `${reason} List them with \`git clean -n\`, then move them to the trash with \`trash <path>\`, or set them aside with \`git stash push -u\`.`;
  if (cmd.name === "git" && /rewrites remote history|--mirror force-updates|remote ref \(/.test(reason)) {
    return "Refused: a forced push drops commits for good. If the old tip matters, push it to another branch first; then use git push --force-with-lease, which stops when the remote holds work this copy has not seen.";
  }
  return null;
}
var UNREAD_SQL_FIX = "The guard can't read the SQL this step runs, and it goes to a database that isn't listed as dev, so it is refused. Put the SQL in one plain file in an earlier call, with no templates, variables or statements built at run time, and pass its literal path (-f <file>). For statements built from a query, run the query first and save the statements it prints.";
function unreadFix(cmd) {
  if (cmd.name === "snow" && cmd.args[0]?.startsWith("-"))
    return "The guard can't tell which command this runs, because an option stands before it. Of snow's options only --config-file goes there; put every other one after the command: snow sql <options>.";
  if (cmd.name === "snow" && snowTemplating(cmd).some((t) => t === "JINJA" || t === "ALL"))
    return "Refused: with Jinja templating on, snow renders the SQL after the guard has read it. Leave out --enable-templating and write the values into the SQL.";
  if (cmd.name === "render")
    return "The guard can't read the SQL this step runs, and the database isn't listed as dev, so it is refused. Write the statements out after -c in single quotes, with no variable, substitution or backslash command that runs a program.";
  return UNREAD_SQL_FIX;
}
function* gatedSteps(commands, command, cwd, lab, log, localPg = LIVE_LOCAL_PG_HOST) {
  let dirs = [cwd];
  for (const outer of commands) {
    if (DIRECTORY_CHANGERS.has(outer.name))
      dirs = directoriesAfter(dirs, outer);
    const outerHold = gatedHold(outer);
    for (const { step: cmd, reason, code, runtime, moves } of outerHold ? [{ step: outer, ...outerHold }] : innerGatedSteps(outer)) {
      const word = cmd.name === "git" ? gitAlias(cmd) : null;
      if (word !== null && !/[*?[{]/.test(word) && !GIT_PROGRAMS.has(word)) {
        yield { cmd, reason, outer, moves, fix: GIT_SLIPS.get(word) ?? `git has no command \`${word}\` here. If it is an alias or a program of yours, write out the command it stands for.` };
        continue;
      }
      const hold = holdOf(cmd, reason, cmd === outer ? sqlPathCandidates(".", cmd) : dirs, runtime);
      if (hold === null)
        continue;
      const recoverable = recoverableFix(cmd, reason);
      if (recoverable !== null) {
        yield { cmd, reason, outer, moves, fix: recoverable };
        continue;
      }
      if (code) {
        yield { cmd, reason, outer, moves, fix: AGENT_FIXES[code], code };
        continue;
      }
      if (runtime) {
        yield { cmd, reason, outer, moves, ...hold === "unread" ? { fix: unreadFix(cmd) } : {} };
        continue;
      }
      if (clientProgramGate(cmd) !== null) {
        yield { cmd, reason, outer, moves };
        continue;
      }
      const standing = cmd === outer ? standingGrantOf(cmd, commands, command) : null;
      if (standing !== null) {
        if (log)
          console.error(`dev-scope: allowed ${cmd.name} under ${standing}`);
        continue;
      }
      const egress = sqlEgressOf(cmd);
      if (egress?.definite && (cmd !== outer || localPgTargetOf(cmd, commands, command, localPg) === null)) {
        const unnamedPg = cmd === outer ? unresolvedPgTargetFix(cmd) : null;
        const fix = cmd !== outer ? null : unnamedPg !== null ? `${egress.reason}: ${unnamedPg}` : unresolvedSnowConnectionFix(cmd, egress.reason);
        yield fix ? { cmd, reason: egress.reason, outer, moves, fix } : { cmd, reason: egress.reason, outer, moves };
        continue;
      }
      let stepDirs = dirs && cmd.chdir ? dirs.map((d) => pathResolve2(d, cmd.chdir)) : dirs;
      for (const move of moves ?? [])
        stepDirs = directoriesAfter(stepDirs, move);
      const listedDb = !egress && cmd === outer && reason.includes(SQL_WRITE) && !changesClusterRoles(cmd, false) ? renderDevHeld(cmd) : null;
      const listed = devScopeTargetOf(cmd, commands, command, cmd === outer);
      const scoped = listed !== null && cmd.name === "snow" && !listed.includes(DEV_ONLY_LOGIN) && !snowSqlReason(reason) ? null : listed;
      const dbtStepOf = dbtCommandOf(cmd);
      const dbtLogin = dbtStepOf && /^dbt (?!macro )/.test(reason) ? dbtDevLogin(dbtStepOf) : null;
      const dev = egress ? scoped?.includes(DEV_ONLY_LOGIN) ? scoped : null : scoped ?? (listedDb ? `dev database ${listedDb.join(", ")}` : null) ?? (dbtLogin?.pinned ? `dbt target, ${DEV_ONLY_LOGIN} ${dbtLogin.user}` : null) ?? (dbtStepOf?.bare && reason === `dbt ${dbtSubcommand(dbtStepOf.args)} ${DBT_WRITE}.` ? dbtDevTarget(dbtStepOf, cmd === outer ? sqlPathCandidates(".", cmd) : stepDirs, commands) : null);
      if (dev !== null) {
        if (log)
          console.error(`dev-scope: allowed ${cmd.name} against ${dev}`);
        continue;
      }
      if (dbtLogin?.meant) {
        yield { cmd, reason, outer, moves, fix: `${reason} It runs without approval as the dev-only login when its dbt part starts with \`dbt ${dbtLogin.words.join(" ")}\`, with no second --target and no other --profiles-dir on the line.` };
        continue;
      }
      const local = cmd === outer ? localPgTargetOf(cmd, commands, command, localPg) : null;
      if (local !== null) {
        if (log)
          console.error(`local-pg: allowed ${cmd.name} against ${local}`);
        continue;
      }
      const redis = cmd === outer ? localRedisTargetOf(cmd, commands, command, localPg) : null;
      if (redis !== null) {
        if (log)
          console.error(`local-redis: allowed ${cmd.name} against ${redis}`);
        continue;
      }
      if (lab && !egress?.definite) {
        let from = dirs && cmd.chdir ? dirs.map((d) => pathResolve2(d, cmd.chdir)) : dirs;
        for (const move of moves ?? [])
          from = directoriesAfter(from, move);
        const target = from && from.every((d) => labTargetOf(cmd, d, command) !== null) ? labTargetOf(cmd, from[0], command) : null;
        if (target !== null) {
          if (log)
            logLabScope(`allowed ${cmd.name} against lab target ${target}`);
          continue;
        }
      }
      const withoutPsqlrc = cmd === outer ? localPgTargetOf(cmd, commands, command, localPg, true) : null;
      if (withoutPsqlrc !== null) {
        yield {
          cmd,
          reason,
          outer,
          moves,
          fix: `${reason}: psql against the scratch Postgres at ${withoutPsqlrc} runs without approval only with -X (--no-psqlrc), since a psqlrc file can connect somewhere other than the -h shown. Run the same command again with -X added.`
        };
        continue;
      }
      const psqlFix = cmd === outer ? renderDevPsqlFix(cmd) : null;
      if (psqlFix !== null) {
        yield { cmd, reason, outer, moves, fix: psqlFix };
        continue;
      }
      const rewrite = cmd === outer ? localPgRewriteOf(cmd, command, localPg) : null;
      if (rewrite !== null) {
        const password = rewrite.pgpass ? `
The password is left out: add the line ${rewrite.pgpass} to ~/.pgpass (mode 0600), since an environment prefix such as PGPASSWORD= also needs approval.` : "";
        yield {
          cmd,
          reason,
          outer,
          moves,
          fix: `${reason}: psql reaches the scratch Postgres at ${rewrite.endpoint} through ${rewrite.via}, which the guard does not resolve, so as written it needs approval. This runs without approval:
${rewrite.line}${password}`
        };
        continue;
      }
      const unknown = cmd.name === "render" ? renderUnknownCommand(cmd.args) : null;
      if (unknown !== null) {
        yield {
          cmd,
          reason,
          outer,
          moves,
          fix: `\`render ${unknown}\` isn't a Render CLI command (Render CLI ${RENDER_CLI_VERSION}): the CLI errors, prints its help, or ignores the word. Check \`render --help\`, or use the Render REST API for reads.`
        };
        continue;
      }
      const unknownFlag = cmd.name === "render" ? renderUnknownFlag(cmd.args) : null;
      if (unknownFlag !== null) {
        yield { cmd, reason, outer, moves, fix: renderUnknownFlagFix(unknownFlag) };
        continue;
      }
      const devExpansion = cmd === outer && cmd.name === "render" ? renderDevExpansionFix(cmd) : null;
      if (devExpansion !== null) {
        yield { cmd, reason, outer, moves, fix: devExpansion };
        continue;
      }
      if ((cmd.name === "snow" || cmd.name === "psql") && (reason.includes(SQL_PATH_MISSING) || reason.includes(SQL_PATH_REPLACED))) {
        yield { cmd, reason, outer, moves, fix: `${reason} Write the file in one call, then run it in the next with its path written out, and the guard reads it first.` };
        continue;
      }
      const unreadOnly = cmd.name === "psql" && ((u) => u !== null && reason === unreadSqlReason("PostgreSQL", u))(unreadSqlExpansion(cmd));
      const unresolved = cmd === outer ? unresolvedPgTargetFix(cmd) : null;
      if (unresolved !== null && !unreadOnly) {
        yield { cmd, reason, outer, moves, fix: `${reason}: ${unresolved}` };
        continue;
      }
      const restore = cmd === outer ? unresolvedPgRestoreTargetFix(cmd) : null;
      if (restore !== null) {
        yield { cmd, reason, outer, moves, fix: `${reason} ${restore}` };
        continue;
      }
      const snowConnection = cmd === outer ? unresolvedSnowConnectionFix(cmd, reason) : null;
      if (snowConnection !== null) {
        yield { cmd, reason, outer, moves, fix: snowConnection };
        continue;
      }
      const run = cmd.name === "psql" ? "psql -f" : "snow sql -f";
      if (reason.includes(SQL_PATH_UNPROVEN) && (cmd.name === "snow" || cmd.name === "psql" && reason.startsWith("PostgreSQL SQL input ("))) {
        yield { cmd, reason, outer, moves, fix: `${reason} Write each path out, or set it to a plain value earlier on the same line, as its own step outside any \`&&\` or \`||\` chain, loop or branch (\`cd /path; F=query.sql; ${run} "$F"\`), and the guard reads the files first.` };
        continue;
      }
      if (dbtCommandOf(cmd) && reason.includes(DBT_MACRO_MISSING)) {
        yield { cmd, reason, outer, moves, fix: `${reason} Write the macro in one call, then run it in the next, and the guard reads it first.` };
        continue;
      }
      const unread = unreadOptionSql(cmd, reason) ? null : unreadSqlExpansion(cmd);
      if (unread !== null && reason === unreadSqlReason(cmd.name === "psql" ? "PostgreSQL" : "Snowflake", unread)) {
        yield { cmd, reason, outer, moves, fix: `${cmd.name === "psql" ? "psql" : "Snowflake"} SQL refused: the guard can't read SQL that comes from a variable, a shell substitution or another program's output. Write the SQL to a file in one call (a program can print it there), then run it in the next, with the same connection and its literal path: ${run} <file>. The guard reads the file first.${unresolved === null ? "" : " It can't name the database this connects to either, so if the SQL writes, also write the host out in that line, with no variable: -h <host>."} Never write a secret value into the SQL; if it needs one, or the line already does this, stop and ask.` };
        continue;
      }
      const fix = !unreadOptionSql(cmd, reason) ? hold === "unread" ? unreadFix(cmd) : undefined : cmd.name === "psql" ? "psql SQL refused: the guard can't read SQL that comes from a variable or a shell substitution in -c. Write the SQL in -c with no variable or substitution, or put it in a file first, in its own call, and pass its literal path: psql -f <file>. Never write a secret value into the SQL; if it needs one, or the line already does this, stop and ask." : "Snowflake SQL refused: the guard can't read SQL that comes from a variable or a shell substitution in -q. Write the SQL in -q with no variable or substitution, or put it in a file first, in its own call, and pass its literal path: snow sql -f <file>. Never write a secret value into the SQL; if it needs one, or the line already does this, stop and ask.";
      yield { cmd, reason: cmd === outer ? snowDevHoldReason(cmd, commands, command, renderDevHoldReason(cmd, reason)) : reason, outer, moves, fix };
    }
  }
}
function describeGate(command, reason, cwd = currentWorkingDir()) {
  const fallback = {
    label: reason,
    summary: plainSentence({ what: "The guard flagged this command as able to delete or overwrite something but couldn't work out what", loss: "check the full command before approving" })
  };
  try {
    const commands = extractCommands(command);
    if (commands[0]?.script)
      commands[0].script.cwd = cwd;
    const found = [...gatedSteps(commands, command, cwd, isLabSession(), false)];
    if (found.length === 0)
      return fallback;
    const gated = [...found.filter((s) => !heldRead(s)), ...found.filter(heldRead)];
    const view = viewShell(command);
    const evaluated = (cmd, unresolved) => {
      const texts = cmd.pos === undefined ? undefined : view.commandAt(cmd.pos)?.argTexts;
      if (!texts || texts.length < cmd.args.length) {
        cmd.args.filter((a) => a.includes("$")).forEach((a) => unresolved.add(clip(a, 40)));
        return cmd;
      }
      const args = texts.slice(texts.length - cmd.args.length).map((t) => {
        const r = evalWord(t, view, cmd.pos);
        r.unresolved.forEach((u) => unresolved.add(u));
        return r.value;
      });
      return { ...cmd, args };
    };
    const cdTo = (dir, next) => next.includes("$") ? undefined : next.startsWith("/") ? next : dir && join4(dir, next);
    const directoryBefore = (target, outer, moves = []) => {
      let dir = cwd;
      for (const c of commands) {
        if (c === outer)
          break;
        if (c.name !== "cd" || !c.args[0])
          continue;
        dir = cdTo(dir, evaluated(c, new Set).args[0]);
      }
      dir = target.chdir ?? outer.chdir ?? dir;
      for (const m of moves)
        dir = m.name === "cd" && m.args[0] ? cdTo(dir, m.args[0]) : undefined;
      return dir;
    };
    const steps = gated.slice(0, 3).map(({ cmd: raw, reason: why, outer, moves }) => {
      const unresolved = new Set;
      const cmd = evaluated(raw, unresolved);
      const sqlDialect = SQL_CLIS[cmd.name] ?? (cmd.name === "snow" && cmd.args[0] === "sql" ? "Snowflake" : null);
      const dirBefore = directoryBefore(raw, outer, moves);
      const found = why.startsWith(OPERATOR_OVERRIDE_LEAD) ? operatorOverrideFlag(raw) : null;
      const override = typeof found === "string" ? found : null;
      const step = override ? overrideStep(cmd, override) : sqlDialect ? sqlStep(sqlDialect, cmd, why.startsWith(SNOW_DEV_HOLD) ? why : undefined) : dbtCommandOf(cmd) && dbtSubcommand(dbtCommandOf(cmd).args) !== "run-operation" ? dbtStep(dbtCommandOf(cmd), dirBefore) : cmd.name === "git-clean" ? gitCleanStep({ ...cmd, args: ["clean", ...cmd.args] }) : cmd.name === "git" && [GIT_EXEC_PATH_MOVED, GIT_NOT_OWN_COMMAND, GIT_RISKY_CONFIG].some((r) => why.includes(r)) ? genericStep(cmd, why) : cmd.name === "git" ? cmd.args[gitSubcommandIndex(cmd.args)] === "clean" ? gitCleanStep(cmd) : gitPushStep(cmd) : cmd.name === "aws" ? awsStep(cmd) : genericStep(cmd, placedReason(raw, why));
      const dir = step.dir === undefined ? dirBefore : step.dir.startsWith("/") || dirBefore === undefined || !dirBefore.startsWith("/") ? step.dir : join4(dirBefore, step.dir);
      const shown = raw.pos === undefined ? raw.raw : evalWord(raw.raw, view, raw.pos, true).value;
      const lines = [...step.lines];
      if (dir)
        lines.push(`Directory: ${code(dir)}`);
      lines.push(`Step needing approval: ${code(clip(oneLine(shown), 320))}`);
      if (unresolved.size) {
        const list = [...unresolved];
        lines.push(`\u26A0\uFE0F ${list.map(code).join(", ")} ${list.length === 1 ? "is" : "are"} only known when the command runs, so the value${list.length === 1 ? "" : "s"} above may differ.`);
      }
      if ([raw.name, ...raw.args].some((w) => w.includes(FILLED)))
        lines.push(`\u26A0\uFE0F Part of this step is ${outer.name === "xargs" ? "what xargs reads" : "each file find matches"}, only known when the command runs.`);
      const plain = { what: `${step.plain.what}${step.plain.inDir && dir ? ` in ${code(dir)}` : ""}${step.plain.note ?? ""}`, loss: step.plain.loss };
      return { label: step.label, lines, plain };
    });
    let label = steps[0].label;
    if (gated.length > 1)
      label += ` + ${gated.length - 1} more destructive step${gated.length > 2 ? "s" : ""}`;
    const lines = [plainSentence(steps[0].plain, gated.length - 1), "", ...steps.flatMap((s, i) => i === 0 ? s.lines : ["", `Also: ${s.label}`, ...s.lines])];
    if (gated.length > steps.length)
      lines.push("", `\u2026and ${gated.length - steps.length} more destructive steps; see the full command.`);
    if (commands.length > gated.length) {
      lines.push("", `Approving runs the whole command (${commands.length} steps), not only the step${gated.length > 1 ? "s" : ""} described here.`);
    }
    const prodChange = (step) => onProduction(step) && !heldRead(step);
    const prodSteps = gated.filter(prodChange);
    if (prodSteps.length && !lines[0].includes("treat it as production")) {
      const claims = prodSteps.map((step) => renderTargetClaim(step.cmd).kind);
      lines.unshift(claims.every((kind) => kind === "dev") ? "Treat this as production: its target is listed as dev, but the guard can't confirm the step stays on it." : claims.every((kind) => kind === "dev" || kind === "unproven") ? "Treat this as production: the guard can't confirm which resource it reaches." : "Treat this as production: its target is not listed as dev.", "");
    }
    lines.push(`Guard rule: ${clip(oneLine(reason), 200)}`);
    const summary = fitLines(lines, CARD_SUMMARY_MAX_CHARS);
    const interpreter = gated.map((step) => /code that reaches a database/.test(step.reason) ? interpreterOf(step.cmd) : null).find((run) => run !== null);
    const note = interpreter ? `

${interpreterDbCardNote(interpreter.name)}` : "";
    const fits = note && summary === lines.join(`
`) && summary.length + note.length <= CARD_SUMMARY_MAX_CHARS;
    return { label: clip(label, CARD_LABEL_MAX_CHARS), summary: fits ? summary + note : summary };
  } catch {
    return fallback;
  }
}
function approvalText(card) {
  return card.summary && card.summary !== card.label ? `${card.label}

${card.summary}` : card.label;
}
function checkRmDecision(cmd, opts = {}) {
  const safe = opts.isExtraSafe ? (p) => isSafePath(p) || opts.isExtraSafe(p) : isSafePath;
  const flags = [];
  const paths = [];
  let endOfFlags = false;
  for (const arg of cmd.args) {
    if (arg === "--") {
      endOfFlags = true;
    } else if (!endOfFlags && arg.startsWith("-")) {
      flags.push(arg);
    } else {
      paths.push(arg);
    }
  }
  const isRecursive = flags.some((f) => /^-[^-]*r/i.test(f) || f === "--recursive");
  const isForce = flags.some((f) => /^-[^-]*f/.test(f) || f === "--force");
  if (paths.length === 0) {
    return `BLOCKED: '${cmd.raw}' \u2014 rm requires an explicit path. Use: trash <path>`;
  }
  const hasDangerousWildcard = paths.some((p) => {
    if (p === "*" || p === "." || p === "..")
      return true;
    if (isRecursive || isForce) {
      if (p === "./*" || p === "../*")
        return true;
    }
    return false;
  });
  if (hasDangerousWildcard) {
    return `BLOCKED: '${cmd.raw}' \u2014 rm with bare wildcard/dot is not allowed. Be explicit about which paths to delete.`;
  }
  for (const p of paths) {
    if (!safe(p) && isProtectedPath(p)) {
      return `BLOCKED: '${cmd.raw}' \u2014 '${p}' is a protected path.`;
    }
  }
  const unsafePaths = paths.filter((p) => !safe(p));
  if (unsafePaths.length > 0) {
    const trashCmd = `trash ${unsafePaths.join(" ")}`;
    return `BLOCKED: rm is not allowed for non-ephemeral paths. Re-run your command using trash instead:

  ${trashCmd}

trash moves files to the trash, where they can be restored. To remove a file for good, such as a credential that must not stay on disk, trash it and then run trash-rm with its absolute path, which asks for approval. Ephemeral paths (tmp, node_modules, dist, build, .cache, coverage, __pycache__, etc.) are allowed with rm.`;
  }
  return null;
}
function shellParseProblem(command) {
  try {
    parseShell(command);
    return null;
  } catch (e) {
    return e instanceof ShellParseError ? unreadReason(command, e) : null;
  }
}
var unreadScript = null;
function unreadReason(command, e) {
  if (e.message === EXPANSION_QUOTE) {
    return "Refused: the guard can't read a quote inside a parameter expansion on this line. Assign the quoted text to a variable first, then use the variable.";
  }
  if (e.message === DOLLAR_QUOTE) {
    return "Refused: the guard can't read a $' inside double quotes on this line. Write it as \\$', or put the text in a file.";
  }
  const fix = e.message.includes("heredoc") ? "Put a heredoc on a named command (not a bare redirect or coproc), with its delimiter quoted whole ('EOF') or not at all (EOF)." : /\$\([^]*<</.test(command) ? "A heredoc inside $(\u2026) is one such case: put its delimiter alone on a line and the ) on the next, or give the text on stdin instead, as git commit -F - <<'EOF' or gh \u2026 --body-file - <<'EOF'." : "If it is quoted text, such as a commit message, single-quote it or give it from a file (git commit -F <file>, --body-file <file>); otherwise run it as simpler separate commands, or write a long script to a file and run the file.";
  return `The guard can't read this command the way bash will run it (${e.message}), so it can't check what runs after that point. ${fix}`;
}
var LITERAL_CREDENTIAL_REASON = "This command contains a literal credential. Move it into an environment variable or the gateway, then run it again.";
var SHELL_EXPANSION = /[$`]/;
function literalWord(word, pathCounts = false) {
  let v;
  if (word.startsWith("'")) {
    const end = word.indexOf("'", 1);
    v = end < 0 ? word.slice(1) : word.slice(1, end);
  } else {
    const quoted = word.startsWith('"');
    const end = quoted ? word.indexOf('"', 1) : -1;
    v = quoted ? end < 0 ? word.slice(1) : word.slice(1, end) : word.split(/[\s;&|)'"]/)[0];
    if (SHELL_EXPANSION.test(v))
      return false;
  }
  return v !== "" && (pathCounts || !/^(?:\/|~\/|\.{1,2}\/)/.test(v));
}
function sqlLiteral(text, dollarQuotes = true) {
  const v = text.replace(/^[EeUu]&?(?=')/, "");
  const nested = /^''([^']+)''/.exec(v);
  if (nested)
    return !/\$[A-Za-z_{(]|`/.test(nested[1]);
  if (v.startsWith("'")) {
    const end = v.indexOf("'", 1);
    const body = end < 0 ? v.slice(1) : v.slice(1, end);
    return body !== "" && !/\$[A-Za-z_{(]|`/.test(body);
  }
  const tag = dollarQuotes ? /^\$([A-Za-z_]\w*)?\$/.exec(v) : null;
  return !!tag && v.indexOf(tag[0], tag[0].length) > tag[0].length;
}
function templatePlaceholder(value) {
  return /^(?:%[a-z]|\{\w*\}|<[^>]*>)$/i.test(value) || /^([*xX\u2022\u25CF#])\1{2,}$/u.test(value);
}
function literalUserinfo(value) {
  const v = value.replace(/^['"]+|['"]+$/g, "");
  const colon = v.indexOf(":");
  if (colon < 0 || SHELL_EXPANSION.test(v))
    return false;
  const password = v.slice(colon + 1);
  if (templatePlaceholder(password || v.slice(0, colon)))
    return false;
  return password === "" ? v.slice(0, colon) !== "" : true;
}
var HEADER_NAME = /\b(?:(?:proxy-)?authorization|(?:x-)?(?:api|auth)[-_]?(?:key|token))\s*:/gi;
var PASSWORD_WORD = /passw(?:or)?d(?:\s|\/\*[\s\S]*?\*\/|--[^\n]*\n)*/gi;
var FILE_VALUED_OPTIONS = new Set(["key", "cert", "cacert", "capath", "pubkey", "proxy-key", "proxy-cert", "proxy-cacert", "proxy-capath", "key-type", "crlfile"]);
var CREDENTIAL_WORDS = ["TOKEN", "SECRET", "PASSWORD", "PASSWD", "PASS", "APIKEY", "PGPASSWORD"];
var LIBPQ_CREDENTIAL_KEYS = ["password", "sslpassword"];
function credentialName(name) {
  const upper = name.toUpperCase();
  if (upper === "REDISCLI_AUTH")
    return true;
  const segments = upper.split(/[_-]+/).filter(Boolean);
  const last = segments[segments.length - 1] ?? "";
  if (CREDENTIAL_WORDS.includes(last))
    return true;
  return last === "KEY" && ["API", "ACCESS", "SECRET", "PRIVATE"].includes(segments[segments.length - 2]);
}
var holdsCredentialItself = (name) => ["TOKEN", "SECRET", "PASSWORD", "PASSWD", "PASS", "PGPASSWORD"].includes(name.toUpperCase().split(/[_-]+/).filter(Boolean).pop() ?? "");
function prefixAssignment(text, at) {
  const before = text.slice(0, at).replace(/\s+$/, "");
  if (before === "" || /[;&|({\n]$/.test(before))
    return true;
  if (/\b(?:export|env|local|readonly|(?:declare|typeset)(?:\s+-\w+)*)$/.test(before))
    return true;
  if (!/\s$/.test(text.slice(0, at)))
    return false;
  const previous = /(\S+)$/.exec(before)?.[1] ?? "";
  return /^[A-Za-z_]\w*\+?=/.test(previous) && prefixAssignment(text, before.length - previous.length);
}
function literalHeaderValue(text) {
  for (const m of text.matchAll(HEADER_NAME)) {
    const at = (m.index ?? 0) + m[0].length;
    const quote = text[(m.index ?? 0) - 1];
    let value;
    if (quote === "'" || quote === '"') {
      const end = text.indexOf(quote, at);
      value = end < 0 ? text.slice(at) : text.slice(at, end);
      if (quote === '"' && SHELL_EXPANSION.test(value))
        continue;
    } else {
      value = /^(?:\\\s|[^\s'"])*/.exec(text.slice(at))[0];
      if (SHELL_EXPANSION.test(value))
        continue;
    }
    const credential = value.replace(/^(?:\\?\s)*(?:(?:Bearer|Basic|Token|Digest|Bot|ApiKey)\b|[A-Za-z]+(?=\\?\s))?(?:\\?\s)*/i, "");
    if (credential.trim() !== "")
      return true;
  }
  return false;
}
var ISSUED_TOKENS = [
  { prefix: "gh[pousr]_", body: "[A-Za-z0-9]{36}", upper: true },
  { prefix: "github_pat_", body: "[A-Za-z0-9]{22}_[A-Za-z0-9]{59}", upper: true },
  { prefix: "glpat-", body: "[A-Za-z0-9_-]{20,}", upper: true },
  { prefix: "xox[abp]-", body: String.raw`\d+(?:-\d+){1,2}-[A-Za-z0-9]{6,}` },
  { prefix: String.raw`xoxe(?:\.xox[abp])?-`, body: String.raw`\d+-[A-Za-z0-9]{20,}` }
];
var ISSUED_TOKEN_RES = ISSUED_TOKENS.map((t) => ({ re: new RegExp(String.raw`(?<=^|[\s=:"'\x60])${t.prefix}(${t.body})(?![A-Za-z0-9_-])`, "g"), upper: t.upper }));
function knownPrefixToken(text) {
  return ISSUED_TOKEN_RES.some(({ re, upper }) => [...text.matchAll(re)].some(([, body]) => {
    const secret = upper ? body.replace(/[-_]/g, "") : body.split("-").pop();
    return new Set(secret).size > 1 && (!upper || /[A-Z]/.test(secret));
  }));
}
function literalUrlUserinfo(text) {
  for (const m of text.matchAll(/\b([a-z][a-z0-9+.-]*):\/\/([^/@\s]{1,400})@/gi)) {
    const user = m[2].replace(/^['"]+/, "").split(":")[0];
    if (!SHELL_EXPANSION.test(user) && knownPrefixToken(user))
      return true;
    if (SHELL_EXPANSION.test(m[2]))
      continue;
    if (literalUserinfo(m[2]))
      return true;
  }
  return false;
}
function proseHoldsCredential(text) {
  return knownPrefixToken(text) || literalUrlUserinfo(text);
}
function containsCredential(text, kind = "any") {
  const dollarQuotes = kind === "any";
  if (literalHeaderValue(text) || knownPrefixToken(text))
    return true;
  if (literalUrlUserinfo(text))
    return true;
  for (const m of text.matchAll(PASSWORD_WORD)) {
    const at = (m.index ?? 0) + m[0].length;
    const after = text.slice(at);
    const own = /(?:^|[\s'"?&;]|--)$/.test(text.slice(0, m.index ?? 0));
    const sqlColumn = /\b(?:WHERE|AND|OR|NOT|SET|ON|WHEN|HAVING|SELECT)\s+$/i.test(text.slice(0, m.index ?? 0));
    if (own && !sqlColumn && m[0].length === (/passw(?:or)?d/i.exec(m[0])?.[0].length ?? 0) && after.startsWith("=") && literalWord(after.slice(1), true))
      return true;
    if (/-$/.test(text.slice(0, m.index ?? 0)))
      continue;
    if (/[\w$]$/.test(text.slice(0, m.index ?? 0)))
      continue;
    const assigned = /^\s*\+?=\s*/.exec(after);
    if (!assigned && m[0].length === (/passw(?:or)?d/i.exec(m[0])?.[0].length ?? 0))
      continue;
    if (sqlLiteral(assigned ? after.slice(assigned[0].length) : after, dollarQuotes))
      return true;
  }
  {
    for (const m of text.matchAll(/\bidentified\s+(?:with\s+\S+\s+)?by\s+(?:password\s+)?/gi))
      if (sqlLiteral(text.slice((m.index ?? 0) + m[0].length), dollarQuotes))
        return true;
    for (const m of text.matchAll(/["`]?(?<!\w)(\w+)["`]?\s*(?:=|<>|!=|(?:\bNOT\s+)?\bLIKE\b|(?:\bNOT\s+)?\bIN\s*\()\s*/gi)) {
      if (credentialName(m[1]) && sqlLiteral(text.slice((m.index ?? 0) + m[0].length), dollarQuotes))
        return true;
    }
  }
  for (const m of text.matchAll(/(?<![\w-])([A-Za-z_][\w-]*)\+?=/g)) {
    if (!credentialName(m[1]) || !prefixAssignment(text, m.index ?? 0))
      continue;
    if (literalWord(text.slice((m.index ?? 0) + m[0].length), holdsCredentialItself(m[1])))
      return true;
  }
  for (const m of text.matchAll(/(?:^|[\s'"])--(?!no-)([a-z0-9-]+)(?=(=|\s+)(\S+))/gi)) {
    if (!credentialName(m[1]) || FILE_VALUED_OPTIONS.has(m[1].toLowerCase()) || m[3].startsWith("-"))
      continue;
    if (m[2] !== "=" && /^(?:password|passwd|pass)$/i.test(m[1]))
      continue;
    if (literalWord(m[3], holdsCredentialItself(m[1])))
      return true;
  }
  for (const m of text.matchAll(/(?:^|\s)(?:-v|--set|--variable)(?:=|\s+|(?=[A-Za-z_]))['"]?([A-Za-z_]\w*)=(\S*)/g)) {
    if (credentialName(m[1]) && literalWord(m[2], holdsCredentialItself(m[1])))
      return true;
  }
  const valueAfter = (rx, check) => [...text.matchAll(rx)].some((m) => check(m[1]));
  if (/\bcurl\b/.test(text)) {
    if (valueAfter(/(?:^|[\s'"])(?:-[A-Za-z]*[uU]\s*|--(?:proxy-)?user(?:=|\s+))(\S+)/g, literalUserinfo))
      return true;
    if (valueAfter(/--(?:proxy-)?oauth2-bearer(?:=|\s+)(\S+)/g, (v) => literalWord(v, true)))
      return true;
  }
  if (/(?:^|[\s;&|(])https?\s/.test(text) && valueAfter(/(?:^|\s)(?:-a|--auth)(?:=|\s+)(\S+)/g, (v) => literalUserinfo(v) || !v.includes(":") && literalWord(v, true)))
    return true;
  if (/\b(?:mysql|mariadb|mysqldump|mysqladmin)\b/.test(text) && valueAfter(/(?:^|\s)-p(\S+)/g, (v) => literalWord(v, true)))
    return true;
  if (/\bredis-cli\b/.test(text) && valueAfter(/(?:^|\s)(?:-a|--pass)(?:\s+|(?=\S))(\S+)/g, (v) => literalWord(v, true)))
    return true;
  return false;
}
var lastEvaluated = null;
function carriesCredential(command, cwd) {
  if (containsCredential(command, "command"))
    return true;
  const sqlClient = (cmd) => SQL_CLIS[cmd.name] || cmd.name === "snow" && cmd.args[0] === "sql";
  try {
    let commands = lastEvaluated?.command === command && lastEvaluated.cwd === cwd ? lastEvaluated.commands : null;
    if (!commands) {
      commands = extractCommands(command);
      if (commands[0]?.script)
        commands[0].script.cwd = cwd;
    }
    const steps = commands.flatMap((c) => [c, ...innerGatedSteps(c).map((g) => g.step)]);
    if (steps.some(libpqCredentialWritten))
      return true;
    const renderTexts = (cmd) => cmd.name === "render" ? psqlCommandTexts(renderPsqlArgs(cmd.args) ?? []) : [];
    const texts = [...new Set(steps.flatMap((cmd) => sqlClient(cmd) ? sqlInputFor(cmd).texts : renderTexts(cmd)))];
    const postgres = new Set(steps.flatMap((cmd) => cmd.name === "psql" ? sqlInputFor(cmd).texts : renderTexts(cmd)));
    return texts.some((t) => containsCredential(t) || postgres.has(t) && sqlConninfoCredential(t));
  } catch {
    return false;
  }
}
function refusingLiteralCredentials(command, verdict, cwd) {
  if (verdict.action === "allow" || !carriesCredential(command, cwd))
    return verdict;
  return { action: "block", reason: LITERAL_CREDENTIAL_REASON };
}
function evaluateBashCommand(command, opts = {}) {
  const cwd = opts.cwd ?? currentWorkingDir();
  if (clientShellVerdicts)
    return refusingLiteralCredentials(command, evaluateBashLine(command, opts), cwd);
  clientShellVerdicts = new Map;
  unreadScript = null;
  try {
    const verdict = evaluateBashLine(command, opts);
    const unread = verdict.action !== "block" && unreadScript ? { action: "block", reason: unreadReason(command, unreadScript) } : verdict;
    return refusingLiteralCredentials(command, unread, cwd);
  } finally {
    clientShellVerdicts = null;
  }
}
function evaluateBashLine(command, opts) {
  const commands = extractCommands(command);
  const ephemeralMktempVariables = findEphemeralMktempVariables(command);
  const lab = isLabSession();
  const cwd = opts.cwd ?? currentWorkingDir();
  if (commands[0]?.script)
    commands[0].script.cwd = cwd;
  lastEvaluated = { command, cwd, commands };
  for (const cmd of commands) {
    const reason = checkHardBlock(cmd) ?? stageAllDuringConflictReason(cmd, cwd);
    if (reason) {
      return { action: "block", reason };
    }
  }
  const renderApi = renderApiLineReason(commands, command);
  if (renderApi)
    return { action: "block", reason: renderApi };
  const redirectWrite = redirectProtectionReason(command, commands, cwd);
  if (redirectWrite)
    return { action: "block", reason: redirectWrite };
  const onecliScriptTokens = onecliTokenInScripts(commands, command);
  if (onecliScriptTokens)
    return { action: "block", reason: onecliScriptTokens };
  const selfKill = selfMatchingKillReason(commands, command);
  if (selfKill)
    return { action: "block", reason: selfKill };
  const merge = noMergeReason(commands, cwd, command);
  if (merge)
    return { action: "block", reason: merge };
  const unreadable = shellParseProblem(command);
  if (unreadable)
    return { action: "block", reason: unreadable };
  const responseSecrets = responseSecretsReason(commands, command);
  if (responseSecrets)
    return { action: "block", reason: responseSecrets };
  for (const cmd of commands) {
    if (cmd.name === "rm") {
      const proven = typeof cmd.pos === "number" ? ephemeralMktempVariables.get(cmd.pos) ?? new Set : new Set;
      const resolved = resolveEphemeralRmArgs(cmd, proven);
      let reason = checkRmDecision(resolved);
      if (reason && lab) {
        const relaxed = checkRmDecision(resolved, { isExtraSafe: isLabWorktreePath });
        if (relaxed === null) {
          logLabScope(`allowed rm against lab target ${resolved.args.filter((a) => !a.startsWith("-")).join(" ")}`);
        }
        reason = relaxed;
      }
      if (reason) {
        return { action: "block", reason };
      }
    }
  }
  if (!opts.skipGate) {
    let first;
    for (const step of gatedSteps(commands, command, cwd, lab, true, opts.localPg)) {
      if (step.fix)
        return { action: "block", reason: `${step.fix}${readLoginHint(step.cmd)}`, ...step.code ? { code: step.code } : {} };
      first ??= placedReason(step.cmd, step.reason);
    }
    if (first !== undefined)
      return { action: "gate", reason: first };
  }
  return { action: "allow" };
}
var GATE_DIR = "/tmp/.claude-destructive-gate";
var GATE_CLAIM_DIR = `${GATE_DIR}/claims`;
var MAX_GATE_WAIT_SECONDS = 60 * 60;
var UNNAMED_GATE_WAIT_MS = 60 * 60 * 1000;
var LEGACY_GATE_WAIT_MS = 60 * 60 * 1000;
var MIN_GATE_WAIT_MS = 60 * 1000;
var gateDeadlineMs;
function nameGateWait(seconds, startedAtMs) {
  gateDeadlineMs = Number.isSafeInteger(seconds) && seconds > 0 && Number.isFinite(startedAtMs) ? startedAtMs + Math.min(seconds, MAX_GATE_WAIT_SECONDS) * 1000 : undefined;
}
function namedGateWaitMs() {
  return gateDeadlineMs === undefined ? undefined : Math.floor(gateDeadlineMs - Date.now());
}
var CLAIM_PUBLISH_TIMEOUT_MS = 15000;
var CLAIM_POLL_INTERVAL_MS = 25;
var CLAIM_MAX_AGE_MS = MAX_GATE_WAIT_SECONDS * 1000;
function gateClaimKey(toolUseId, action) {
  return createHash3("sha256").update(`${toolUseId}\x00${action}`).digest("hex").slice(0, 32);
}
function sweepStaleClaims(nowMs) {
  let entries;
  try {
    entries = readdirSync(GATE_CLAIM_DIR);
  } catch {
    return;
  }
  for (const entry of entries) {
    const full = `${GATE_CLAIM_DIR}/${entry}`;
    try {
      if (nowMs - statSync3(full).mtimeMs > CLAIM_MAX_AGE_MS)
        unlinkSync(full);
    } catch {}
  }
}
function isDecidedGateStatus(status) {
  return status === "delivered" || status === "failed";
}
function gateRequestAlreadyDecided(requestId) {
  const { Database } = __require("bun:sqlite");
  let db;
  try {
    db = new Database(NANOCLAW_INBOUND_DB, { readonly: true });
    db.exec("PRAGMA busy_timeout = 2000");
    const row = db.prepare("SELECT status FROM delivered WHERE message_out_id = ?").get(requestId);
    return isDecidedGateStatus(row?.status);
  } catch {
    return true;
  } finally {
    try {
      db?.close();
    } catch {}
  }
}
function claimGateRequest(key, nowMs = Date.now()) {
  const lockPath = `${GATE_CLAIM_DIR}/${key}.lock`;
  const claimPath = `${GATE_CLAIM_DIR}/${key}`;
  try {
    mkdirSync(GATE_CLAIM_DIR, { recursive: true });
    sweepStaleClaims(nowMs);
  } catch {
    return { owner: true };
  }
  try {
    closeSync3(openSync3(lockPath, "wx"));
    return { owner: true };
  } catch (err) {
    if (err?.code !== "EEXIST")
      return { owner: true };
  }
  const deadline = nowMs + CLAIM_PUBLISH_TIMEOUT_MS;
  while (Date.now() < deadline) {
    try {
      const requestId = readFileSync3(claimPath, "utf-8").trim();
      if (requestId)
        return { owner: false, requestId };
    } catch {}
    if (!existsSync2(lockPath))
      break;
    sleepSync(CLAIM_POLL_INTERVAL_MS);
  }
  try {
    const requestId = readFileSync3(claimPath, "utf-8").trim();
    if (requestId)
      return { owner: false, requestId };
  } catch {}
  return { owner: false, requestId: null };
}
function publishGateClaim(key, requestId) {
  const claimPath = `${GATE_CLAIM_DIR}/${key}`;
  try {
    writeFileSync(`${claimPath}.tmp`, requestId);
    renameSync(`${claimPath}.tmp`, claimPath);
  } catch {}
}
function abandonGateClaim(key) {
  try {
    unlinkSync(`${GATE_CLAIM_DIR}/${key}.lock`);
  } catch {}
}
var SLEEP_BUFFER = new Int32Array(new SharedArrayBuffer(4));
function sleepSync(ms) {
  Atomics.wait(SLEEP_BUFFER, 0, 0, ms);
}
function driveGate(steps) {
  for (let step = steps.next();; step = steps.next()) {
    if (step.done)
      return step.value;
    sleepSync(step.value);
  }
}
var DESTRUCTIVE_GATE_ACTION = "request_destructive_gate";
var PROD_GATE_ACTION = "request_prod_gate";
var EMAIL_GATE_ACTION = "request_bash_gate";
var SEND_GATE_ACTION = "request_send_gate";
function shellCwdOf(call) {
  const hookCwd = typeof call.cwd === "string" ? call.cwd : process.cwd();
  const workdir = call.tool_input?.workdir;
  return typeof workdir === "string" && workdir ? pathResolve2(hookCwd, workdir) : hookCwd;
}
function gateRequestContent(requestId, label, summary, command, action, card = {}, toolUseId, waitMs, deadlineAt) {
  return JSON.stringify({
    action,
    requestId,
    label,
    summary,
    command,
    ...card.pureSend ? { pureSend: true } : {},
    ...card.fullSummary !== undefined ? { fullSummary: card.fullSummary } : {},
    ...card.wholeEmail !== undefined ? { wholeEmail: card.wholeEmail } : {},
    ...card.sendParts !== undefined ? { sendParts: card.sendParts } : {},
    ...card.textFlattened ? { textFlattened: true } : {},
    ...card.textInFile ? { textInFile: true } : {},
    ...card.postFields !== undefined ? { postFields: card.postFields } : {},
    ...toolUseId ? { toolUseId } : {},
    ...waitMs !== undefined ? { waitMs } : {},
    ...deadlineAt !== undefined ? { deadlineAt } : {}
  });
}
function writeGateRequest(label, summary, command, action = "request_destructive_gate", card = {}, toolUseId, waitMs, deadlineAt) {
  const { Database } = __require("bun:sqlite");
  const requestId = `gate-${Date.now()}-${randomBytes(4).toString("hex")}`;
  const content = gateRequestContent(requestId, label, summary, command, action, card, toolUseId, waitMs, deadlineAt);
  const outbound = new Database(NANOCLAW_OUTBOUND_DB);
  outbound.exec("PRAGMA busy_timeout = 5000");
  const inbound = new Database(NANOCLAW_INBOUND_DB, { readonly: true });
  inbound.exec("PRAGMA busy_timeout = 5000");
  try {
    outbound.exec("BEGIN IMMEDIATE");
    try {
      const maxOut = outbound.prepare("SELECT COALESCE(MAX(seq), 0) AS m FROM messages_out").get().m;
      const maxIn = inbound.prepare("SELECT COALESCE(MAX(seq), 0) AS m FROM messages_in").get().m;
      const max = Math.max(maxOut, maxIn);
      const seq = max % 2 === 0 ? max + 1 : max + 2;
      outbound.prepare(`INSERT INTO messages_out (id, seq, timestamp, kind, content)
                     VALUES ($id, $seq, datetime('now'), 'system', $content)`).run({ $id: requestId, $seq: seq, $content: content });
      outbound.exec("COMMIT");
    } catch (err) {
      try {
        outbound.exec("ROLLBACK");
      } catch {}
      throw err;
    }
  } finally {
    outbound.close();
    inbound.close();
  }
  return requestId;
}
function gateReceiptOf(content) {
  return "gate-v1:" + createHash3("sha256").update(JSON.stringify(JSON.parse(content)), "utf8").digest("hex");
}
function deliveredDecision(row, receipt) {
  if (row?.status === "failed")
    return "denied";
  if (row?.status !== "delivered")
    return null;
  return row.gate_receipt === receipt ? "approved" : "refused";
}
function hostRefusal(row) {
  return row?.status === "failed" && typeof row.error === "string" && /^Email send refused before any card:/.test(row.error) ? row.error : null;
}
function peerReceipt(stored, own) {
  if (stored === null)
    return null;
  try {
    const { requestId: _theirs, deadlineAt: _theirDeadline, ...peer } = JSON.parse(stored);
    const { requestId: _ours, deadlineAt: _ourDeadline, ...mine } = JSON.parse(own);
    const keys = new Set([...Object.keys(peer), ...Object.keys(mine)]);
    for (const key of keys)
      if (JSON.stringify(peer[key]) !== JSON.stringify(mine[key]))
        return null;
    return gateReceiptOf(stored);
  } catch {
    return null;
  }
}
function claimedPeerReceipt(stored, requestId, own) {
  if (stored === null)
    return null;
  try {
    const { requestId: theirs } = JSON.parse(stored);
    const { toolUseId } = JSON.parse(own);
    if (theirs !== requestId || typeof toolUseId !== "string" || !toolUseId)
      return null;
  } catch {
    return null;
  }
  return peerReceipt(stored, own);
}
function filedDeadline(stored, requestId) {
  let filed = {};
  try {
    filed = JSON.parse(stored ?? "null") ?? {};
  } catch {}
  if (typeof filed.deadlineAt === "number" && Number.isFinite(filed.deadlineAt))
    return filed.deadlineAt;
  const askedAt = Number(/^gate-(\d+)-/.exec(requestId)?.[1] ?? Number.NaN);
  if (!Number.isFinite(askedAt))
    return -Infinity;
  const waitMs = typeof filed.waitMs === "number" && Number.isFinite(filed.waitMs) && filed.waitMs >= 1 ? Math.min(Math.floor(filed.waitMs), MAX_GATE_WAIT_SECONDS * 1000) : LEGACY_GATE_WAIT_MS;
  return askedAt + waitMs;
}
function stagedRequest(requestId) {
  const { Database } = __require("bun:sqlite");
  let db;
  try {
    db = new Database(NANOCLAW_OUTBOUND_DB, { readonly: true });
    db.exec("PRAGMA busy_timeout = 2000");
    const row = db.prepare("SELECT content FROM messages_out WHERE id = ?").get(requestId);
    return typeof row?.content === "string" ? row.content : null;
  } catch {
    return null;
  } finally {
    try {
      db?.close();
    } catch {}
  }
}
var RECEIPT_REFUSAL = "Refused: the host's approval does not name the request this hook staged (its receipt differs or is missing), so the command was not run. Ask for approval again.";
function* pollDeliveredSteps(requestId, deadline, receipt, onRefused) {
  const { Database } = __require("bun:sqlite");
  while (Date.now() < deadline) {
    const db = new Database(NANOCLAW_INBOUND_DB, { readonly: true });
    db.exec("PRAGMA busy_timeout = 2000");
    let decision;
    let refusedBeforeCard;
    try {
      const row = db.prepare("SELECT * FROM delivered WHERE message_out_id = ?").get(requestId);
      decision = deliveredDecision(row, receipt);
      refusedBeforeCard = hostRefusal(row);
    } catch {
      db.close();
      return "denied";
    } finally {
      db.close();
    }
    if (decision === "refused" || refusedBeforeCard !== null) {
      const refusal = refusedBeforeCard ?? RECEIPT_REFUSAL;
      if (onRefused)
        onRefused(refusal);
      else
        process.stderr.write(`${refusal}
`);
      return "denied";
    }
    if (decision === "approved" && Date.now() >= deadline)
      return "timeout";
    if (decision)
      return decision;
    yield 500;
  }
  return "timeout";
}
function* gateRequestSteps(command, reason, opts) {
  const label = opts.label ?? reason;
  const summary = opts.summary ?? reason;
  const waitMs = namedGateWaitMs();
  if (waitMs !== undefined && waitMs < MIN_GATE_WAIT_MS)
    return "timeout";
  const deadlineAt = Date.now() + (waitMs ?? UNNAMED_GATE_WAIT_MS);
  const key = opts.toolUseId ? gateClaimKey(opts.toolUseId, opts.action) : null;
  if (key) {
    const claim = claimGateRequest(key);
    if (!claim.owner && claim.requestId && !gateRequestAlreadyDecided(claim.requestId)) {
      const own = gateRequestContent(claim.requestId, label, summary, command, opts.action, opts.card, opts.toolUseId, waitMs, deadlineAt);
      const stored = stagedRequest(claim.requestId);
      const receipt = claimedPeerReceipt(stored, claim.requestId, own);
      if (receipt)
        return yield* pollDeliveredSteps(claim.requestId, Math.min(deadlineAt, filedDeadline(stored, claim.requestId)), receipt, opts.onRefused);
    }
  }
  let requestId;
  try {
    requestId = writeGateRequest(label, summary, command, opts.action, opts.card, key ? opts.toolUseId : undefined, waitMs, deadlineAt);
  } catch (err) {
    if (key)
      abandonGateClaim(key);
    opts.onStageError?.(err);
    return "denied";
  }
  if (key)
    publishGateClaim(key, requestId);
  const receipt = gateReceiptOf(gateRequestContent(requestId, label, summary, command, opts.action, opts.card, key ? opts.toolUseId : undefined, waitMs, deadlineAt));
  return yield* pollDeliveredSteps(requestId, deadlineAt, receipt, opts.onRefused);
}
function runNanoclawGate(command, reason, onStageError, toolUseId, cwd, onRefused) {
  return driveGate(nanoclawGateSteps(command, reason, onStageError, toolUseId, cwd, onRefused));
}
function* nanoclawGateSteps(...[command, reason, onStageError, toolUseId, cwd, onRefused]) {
  const action = changesProduction(command, cwd) ? PROD_GATE_ACTION : DESTRUCTIVE_GATE_ACTION;
  return yield* gateRequestSteps(command, reason, { action, onStageError, toolUseId, ...describeGate(command, reason, cwd), onRefused });
}
var heldOnDev = (step) => step.cmd === step.outer && renderDevHeld(step.cmd) !== null;
var heldRead = (step) => step.cmd.name === "render" && step.reason.includes(RENDER_READ_HOLD);
var onProduction = (step) => step.reason.includes(CLIENT_PROGRAM_GATE) || !heldOnDev(step) && (step.cmd.name === "render" || step.reason.includes(RENDER_CHANGE_REASON) || /\brender\b/.test(step.cmd.raw));
function changesProduction(command, cwd = currentWorkingDir()) {
  try {
    const commands = extractCommands(command);
    if (commands[0]?.script)
      commands[0].script.cwd = cwd;
    return [...gatedSteps(commands, command, cwd, isLabSession(), false)].some((step) => onProduction(step) || heldOnDev(step) && renderDeletesDatastore(step.cmd));
  } catch {
    return /\brender\b/.test(command);
  }
}
function runEmailGate(command, reason, onStageError, summary, toolUseId, card, draft) {
  return driveGate(emailGateSteps(command, reason, onStageError, summary, toolUseId, card, draft));
}
function* emailGateSteps(...[command, reason, onStageError, summary, toolUseId, card, draft]) {
  const decision = yield* gateRequestSteps(command, reason, { action: EMAIL_GATE_ACTION, onStageError, summary, toolUseId, card, onRefused: draft?.onChanged });
  if (decision !== "approved" || !draft)
    return decision;
  const refusal = (draft.account ? accountChangedSince(draft.account) : null) ?? (draft.binding ? draftChangedSince(draft.binding, draft.gwsBin) : null);
  if (refusal === null)
    return "approved";
  draft.onChanged(refusal);
  return "denied";
}
function runSendGate(command, reason, onStageError, summary, toolUseId, send = {}, payload) {
  return driveGate(sendGateSteps(command, reason, onStageError, summary, toolUseId, send, payload));
}
function* sendGateSteps(...[command, reason, onStageError, summary, toolUseId, send = {}, payload]) {
  const card = {
    ...send.sendParts ? { sendParts: send.sendParts, ...send.textFlattened ? { textFlattened: true } : {} } : {},
    ...send.pureSend ? { pureSend: true } : {},
    ...send.fullSummary !== undefined ? { fullSummary: send.fullSummary } : {},
    ...send.wholeEmail !== undefined ? { wholeEmail: send.wholeEmail } : {},
    ...send.textInFile ? { textInFile: true } : {},
    ...send.postFields ? { postFields: send.postFields } : {}
  };
  const decision = yield* gateRequestSteps(command, reason, { action: SEND_GATE_ACTION, onStageError, summary, toolUseId, card, onRefused: payload?.onChanged });
  if (decision !== "approved" || !payload?.binding)
    return decision;
  const refusal = payloadChangedSince(payload.binding);
  if (refusal === null)
    return "approved";
  payload.onChanged(refusal);
  return "denied";
}
var MERGE_SCOPE_FILE_ENV = "BOOTSTRAP_MERGE_SCOPE_FILE";
var MERGE_SCOPE_FILE = "merge-scope.local.json";
var GITHUB_REPO_IN_TEXT_RE = /github\.com(?::\d+)?[/:]([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?(?=[/?#\s]|$)/;
var UNKNOWN_WORD_RE = /[$`]|\{\}/;
var API_MERGE_RE = /(?:^|[\s/])repos\/(\S+?)\/(?:pulls\/[^/\s]+\/merge|merges|merge-upstream)\b/;
var HTTP_CLIENTS = new Set(["curl", "wget", "http", "https", "xh", "xhs"]);
var GRAPHQL_MERGE_RE = /\b(?:mergePullRequest|enablePullRequestAutoMerge|mergeBranch)\b/;
function parseMergeScope(text) {
  let raw;
  try {
    raw = JSON.parse(text);
  } catch {
    return null;
  }
  const entries = raw?.noMerge;
  if (!entries || typeof entries !== "object" || Array.isArray(entries))
    return null;
  const workgroups = raw.workgroups;
  if (workgroups !== undefined && !(Array.isArray(workgroups) && workgroups.every((w) => typeof w === "string" && /^[A-Za-z0-9._-]{1,128}$/.test(w))))
    return null;
  const scope = new Map;
  if (workgroups !== undefined)
    scope.workgroups = workgroups;
  for (const [repo, branches] of Object.entries(entries)) {
    if (!ORG_REPO_RE.test(repo) || !Array.isArray(branches) || branches.length === 0 || !branches.every((b) => typeof b === "string" && /^[A-Za-z0-9._/-]{1,200}$/.test(b))) {
      return null;
    }
    scope.set(repo.toLowerCase(), new Set(branches));
  }
  return scope;
}
function currentMergeScope() {
  const text = readDeploymentFile(deploymentFilePath(MERGE_SCOPE_FILE, MERGE_SCOPE_FILE_ENV));
  return text === null || text === "unreadable" ? text : parseMergeScope(text) ?? "unreadable";
}
function githubRepoOf(value) {
  const url = GITHUB_REPO_IN_TEXT_RE.exec(value);
  if (url)
    return `${url[1]}/${url[2]}`.toLowerCase();
  return ORG_REPO_RE.test(value) && !REPO_URL_RE.test(value) ? value.replace(/\.git$/, "").toLowerCase() : null;
}
function physicalPath2(dir) {
  let existing = pathResolve2(dir);
  const rest = [];
  for (;; ) {
    try {
      return join4(realpathSync4(existing), ...rest);
    } catch {
      const parent = dirname4(existing);
      if (parent === existing)
        return pathResolve2(dir);
      rest.unshift(basename2(existing));
      existing = parent;
    }
  }
}
function gitDirsOf(dir) {
  let current = physicalPath2(dir);
  for (;; ) {
    try {
      return gitDirsAt(join4(current, ".git"));
    } catch {
      const parent = dirname4(current);
      if (parent === current)
        return null;
      current = parent;
    }
  }
}
function gitDirsAt(dotGit) {
  const stat = statSync3(dotGit);
  let gitDir = dotGit;
  if (stat.isFile()) {
    const pointer = /^gitdir:\s*(.+)$/m.exec(readFileSync3(dotGit, "utf-8"));
    if (!pointer)
      return null;
    gitDir = pathResolve2(dirname4(dotGit), pointer[1].trim());
  }
  let commonDir = gitDir;
  try {
    commonDir = pathResolve2(gitDir, readFileSync3(join4(gitDir, "commondir"), "utf-8").trim());
  } catch {
    commonDir = gitDir;
  }
  return { gitDir, commonDir };
}
function checkoutRemoteRepo(dir, remote = "origin") {
  const dirs = gitDirsOf(dir);
  if (!dirs)
    return null;
  let config;
  try {
    config = readFileSync3(join4(dirs.commonDir, "config"), "utf-8");
  } catch {
    return null;
  }
  const section = new RegExp(String.raw`^\[remote\s+"${remote.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}"\]([^[]*)`, "m").exec(config);
  const url = section ? /(?=u)(?<=^\s*)url\s*=\s*(.+)$/m.exec(section[1])?.[1].trim() : undefined;
  return url ? githubRepoOf(url) : null;
}
function checkoutRemoteRepos(dir) {
  const dirs = gitDirsOf(dir);
  if (!dirs)
    return [null];
  let config;
  try {
    config = readFileSync3(join4(dirs.commonDir, "config"), "utf-8");
  } catch {
    return [null];
  }
  const names = [...config.matchAll(/^\[remote\s+"([^"]+)"\]/gm)].map((m) => m[1]);
  const pushUrls = [...config.matchAll(/(?=p)(?<=^\s*)(?:pushRemote|pushDefault)\s*=\s*(.+)$/gim)].map((m) => m[1].trim()).filter((v) => !names.includes(v));
  const repos = [...names.map((name) => checkoutRemoteRepo(dir, name)), ...pushUrls.map(githubRepoOf)];
  return repos.length ? repos : [null];
}
function pushedSubmoduleRepos(args, dir) {
  const flags = args.filter((a) => a.startsWith("--recurse-submodules") || a === "--no-recurse-submodules");
  const last = flags.at(-1);
  let mode = last === "--no-recurse-submodules" ? "no" : last?.split("=")[1];
  for (let i = 0;mode === undefined && i < args.length - 1; i++) {
    if (args[i] === "-c")
      mode = /^push\.recursesubmodules=(.*)$/i.exec(args[i + 1])?.[1].toLowerCase();
  }
  const dirs = gitDirsOf(dir);
  if (!dirs)
    return mode === "on-demand" || mode === "only" ? [null] : [];
  if (mode === undefined) {
    try {
      mode = /^\[push\]([^[]*)/m.exec(readFileSync3(join4(dirs.commonDir, "config"), "utf-8"))?.[1].match(/(?=r)(?<=^\s*)recurseSubmodules\s*=\s*(\S+)/im)?.[1].toLowerCase();
    } catch {
      mode = undefined;
    }
  }
  if (mode !== "on-demand" && mode !== "only")
    return [];
  let top = physicalPath2(dir);
  while (!existsSync2(join4(top, ".git")) && dirname4(top) !== top)
    top = dirname4(top);
  let modules;
  try {
    modules = readFileSync3(join4(top, ".gitmodules"), "utf-8");
  } catch {
    return [];
  }
  const owners = checkoutRemoteRepos(dir).map((r) => r?.split("/")[0] ?? null);
  return [...modules.matchAll(/(?=u)(?<=^\s*)url\s*=\s*(.+)$/gm)].flatMap((m) => {
    const url = m[1].trim();
    const sibling = /^\.\.\/([\w.-]+?)(?:\.git)?\/?$/.exec(url)?.[1];
    if (url.startsWith("."))
      return sibling ? owners.map((o) => o ? `${o}/${sibling}`.toLowerCase() : null) : [null];
    return [githubRepoOf(url)];
  });
}
function checkoutBranch(dir) {
  const dirs = gitDirsOf(dir);
  if (!dirs)
    return null;
  try {
    return /^ref:\s*refs\/heads\/(.+)$/m.exec(readFileSync3(join4(dirs.gitDir, "HEAD"), "utf-8"))?.[1].trim() ?? null;
  } catch {
    return null;
  }
}
var INERT_COMMANDS = new Set(["echo", "printf", "true", "false", "test", "[", "pwd", "ls", "cat", "head", "tail", "wc", "grep", "rg", "sleep", "date", "which", "export"]);
var INERT_GIT = new Set([
  "add",
  "commit",
  "status",
  "log",
  "diff",
  "show",
  "fetch",
  "pull",
  "rev-parse",
  "ls-files",
  "tag",
  "merge-base",
  "describe",
  "blame",
  "grep",
  "merge",
  "archive",
  "ls-remote",
  "cherry-pick",
  "revert",
  "reset",
  "restore",
  "rm",
  "mv",
  "apply",
  "shortlog",
  "rev-list",
  "cat-file",
  "for-each-ref",
  "show-ref",
  "check-ignore",
  "clean",
  "notes"
]);
var INERT_GH = new Set(["pr view", "pr list", "pr status", "pr checks", "pr diff", "pr create", "pr edit", "pr comment", "pr review", "pr ready", "pr close", "pr reopen", "repo view", "api", "auth", "issue", "run", "workflow", "search", "label", "release", "secret", "variable", "cache", "gist", "browse", "status"]);
function isMergeOrPush(c) {
  if (c.name === "git")
    return c.args[gitSubcommandIndex(c.args)] === "push";
  const g = c.name === "gh" ? ghArgs(c.args).args : [];
  return g[0] === "pr" && g[1] === "merge" || g[0] === "repo" && g[1] === "sync";
}
function leavesCheckoutAlone(c) {
  if (DIRECTORY_CHANGERS.has(c.name) || INERT_COMMANDS.has(c.name))
    return true;
  if (c.name === "gh") {
    const g = ghArgs(c.args).args;
    return !g[0]?.startsWith("-") && (INERT_GH.has(g[0]) || INERT_GH.has(`${g[0]} ${g[1]}`));
  }
  if (c.name !== "git" || (c.env ?? []).some((e) => /^GIT_(?:DIR|WORK_TREE)=/.test(e)))
    return false;
  const at = gitSubcommandIndex(c.args);
  const sub = c.args[at];
  if (INERT_GIT.has(sub))
    return true;
  const rest = c.args.slice(at + 1);
  if (sub === "branch")
    return !rest.some((a) => /^-[a-zA-Z]*[mMcC]|^--(?:move|copy)$/.test(a));
  if (sub === "worktree")
    return rest[0] === "list";
  if (sub === "stash")
    return rest[0] !== "branch";
  if (sub === "remote") {
    const words = rest.filter((a) => a !== "-v" && a !== "--verbose");
    return words.length === 0 || ["show", "get-url"].includes(words[0]);
  }
  if (sub === "config")
    return rest.some((a) => ["--get", "--get-all", "--get-regexp", "--list", "-l"].includes(a));
  return false;
}
function pushedBranches(args, current) {
  const sub = gitSubcommandIndex(args);
  const rest = args.slice(sub + 1);
  if (rest.some((a) => /^--[a-z]/.test(a) && ["all", "mirror", "branches"].some((o) => o.startsWith(a.slice(2)))))
    return null;
  const positionals = pushArgsWithoutValues(rest).filter((a) => !a.startsWith("-"));
  const refspecs = positionals.slice(1);
  if (refspecs.length === 0 && rest.includes("--tags"))
    return [];
  if (refspecs.length === 0)
    return current ? [current] : null;
  const names = [];
  for (const spec of refspecs) {
    if (spec.replace(/^\+/, "") === ":")
      return null;
    const target = (spec.includes(":") ? spec.slice(spec.indexOf(":") + 1) : spec).replace(/^\+/, "").replace(/^(?:refs\/)?heads\//, "");
    if (target === "HEAD" || target === "@" || target === "") {
      if (!current)
        return null;
      names.push(current);
    } else if (/[$`*~^]/.test(target) || UNKNOWN_WORD_RE.test(target) || /^@\{/.test(target)) {
      return null;
    } else {
      names.push(target);
    }
  }
  return names;
}
function assignedValue(name, cmd, commands) {
  const pick = (entries) => entries.map((e) => e.startsWith(`${name}=`) ? e.slice(name.length + 1) : undefined).filter((v) => v !== undefined).at(-1);
  return pick(cmd.env ?? []) ?? pick(commands.slice(0, commands.indexOf(cmd)).flatMap((c) => c.name === "export" ? c.args : [])) ?? process.env[name];
}
function ghArgs(args) {
  const rest = [];
  let repo;
  for (let i = 0;i < args.length; i++) {
    const a = args[i];
    if (a === "-R" || a === "--repo")
      repo = args[++i];
    else if (a.startsWith("--repo="))
      repo = a.slice("--repo=".length);
    else if (/^-R./.test(a))
      repo = a.slice(2);
    else
      rest.push(a);
  }
  return { args: rest, repo };
}
function noMergeReason(commands, cwd, line) {
  const scope = currentMergeScope();
  if (scope === null)
    return null;
  const refused = (repo, what) => {
    if (scope === "unreadable")
      return `${what}: merge-scope.local.json can't be read, so every merge is refused until it's fixed.`;
    if (repo === null || !scope.has(repo))
      return null;
    return `${what} in ${repo}, which belongs to another team. Open the pull request as a draft and hand it to them; agents never merge there.`;
  };
  let dirs = [cwd];
  let alone = true;
  const steps = [];
  let moved = false;
  let inputRun = null;
  const addRuns = (cmd, depth) => {
    for (const { inner, tail } of execRuns(cmd)) {
      const inside = innerSteps(inner, tail);
      if (inside === RUNS_VARIABLE || depth > 4) {
        inputRun = refused(null, "A command taken from input") ?? `A command xargs, find or git submodule foreach takes from its input may merge or push, so it is refused while merge-scope.local.json lists repositories. ${SIMPLE_COMMAND}`;
        continue;
      }
      for (const step of inside) {
        steps.push({ cmd: step, places: [null], known: false, siblings: inside, moved: true });
        addRuns(step, depth + 1);
      }
    }
  };
  for (const cmd of commands) {
    if (DIRECTORY_CHANGERS.has(cmd.name))
      dirs = directoriesAfter(dirs, { ...cmd, args: cmd.args.map(tildeExpanded) });
    const chdir = tildeExpanded(cmd.chdir ?? ".");
    const places = dirs && !UNKNOWN_WORD_RE.test(chdir) && !chdir.startsWith("~") ? dirs.map((d) => pathResolve2(d, chdir)) : [null];
    steps.push({ cmd, places, known: alone, siblings: commands, moved });
    addRuns(cmd, 0);
    if (!leavesCheckoutAlone(cmd))
      alone = false;
    if ((cmd.name === "git" || cmd.name === "gh") && !leavesCheckoutAlone(cmd) && !isMergeOrPush(cmd))
      moved = true;
  }
  const lower = line.toLowerCase();
  const listed = scope === "unreadable" || [...scope.keys()].some((repo) => lower.includes(repo)) || steps.some(({ cmd, places }) => places.some((dir) => namedCheckouts(cmd, dir).some((d) => checkoutRemoteRepos(d).some((r) => r !== null && scope.has(r)))));
  const lenient = scope !== "unreadable" && scope.workgroups !== undefined && !listed && !scope.workgroups.includes(process.env.NANOCLAW_WORKGROUP_ID ?? "");
  if (lenient && inputRun)
    return null;
  for (const { cmd, places, known, siblings, moved } of steps) {
    for (const dir of places) {
      const reason = noMergeStepReason(cmd, siblings, dir, scope, refused, line, known || !listed && !moved && dir !== null, lenient);
      if (reason)
        return reason;
    }
  }
  return inputRun;
}
var SIMPLE_COMMAND = "Run the merge or push as a single simple command, from the checkout, with its repository and branch written out.";
function apiMergeTarget(text, ghRepo, dir, remotesOf) {
  const matches = [...text.matchAll(new RegExp(API_MERGE_RE.source, "g"))];
  if (matches.length === 0)
    return;
  const out = [];
  for (const match of matches) {
    if (UNKNOWN_WORD_RE.test(match[0]))
      return "unresolved";
    if (!/\{owner\}|\{repo\}/.test(match[1])) {
      out.push(match[1].toLowerCase());
      continue;
    }
    if (ghRepo !== undefined && UNKNOWN_WORD_RE.test(ghRepo))
      return "unresolved";
    if (ghRepo === undefined && dir === null)
      return "unplaced";
    const fills = ghRepo !== undefined ? [githubRepoOf(ghRepo)] : remotesOf(dir);
    for (const fill of fills) {
      if (fill === null) {
        out.push(null);
        continue;
      }
      const [owner, repo] = fill.split("/");
      out.push(match[1].replace("{owner}", owner).replace("{repo}", repo).toLowerCase());
    }
  }
  return out;
}
function tildeExpanded(word) {
  const home = process.env.HOME || homedir3();
  return word === "~" ? home : word.startsWith("~/") ? join4(home, word.slice(2)) : word;
}
function namedCheckouts(cmd, dir) {
  if (dir === null)
    return [];
  const found = [dir];
  if (cmd.name !== "git")
    return found;
  for (const assignment of cmd.env ?? []) {
    const value = /^GIT_(?:DIR|WORK_TREE)=(.+)$/.exec(assignment)?.[1];
    if (value && !UNKNOWN_WORD_RE.test(value))
      found.push(pathResolve2(dir, tildeExpanded(value)), dirname4(pathResolve2(dir, tildeExpanded(value))));
  }
  let at = dir;
  const sub = gitSubcommandIndex(cmd.args);
  for (let i = 0;i < sub; i++) {
    const a = cmd.args[i];
    const flag = /^(-C|--git-dir|--work-tree)(?:=(.*))?$/.exec(a);
    if (!flag)
      continue;
    const given = flag[2] ?? cmd.args[++i];
    const value = given === undefined ? undefined : tildeExpanded(given);
    if (value === undefined || UNKNOWN_WORD_RE.test(value) || value.startsWith("~"))
      continue;
    const named = pathResolve2(at, value);
    if (flag[1] === "-C")
      at = named;
    found.push(named, dirname4(named));
  }
  return found;
}
function gitPushDir(args, dir) {
  let at = dir;
  const sub = gitSubcommandIndex(args);
  for (let i = 0;i < sub; i++) {
    if (/^--(?:git-dir|work-tree)(?:=|$)/.test(args[i]))
      return null;
    const value = args[i] === "-C" ? tildeExpanded(args[++i] ?? "") : undefined;
    if (value === undefined)
      continue;
    if (at === null || UNKNOWN_WORD_RE.test(value) || value.startsWith("~"))
      return null;
    at = pathResolve2(at, value);
  }
  return at;
}
var GH_MERGE_VALUE_FLAGS = new Set(["-b", "--body", "-F", "--body-file", "-t", "--subject", "--match-head-commit", "-A", "--author-email"]);
function ghMergeSelector(args) {
  for (let i = 0;i < args.length; i++) {
    if (GH_MERGE_VALUE_FLAGS.has(args[i]))
      i++;
    else if (!args[i].startsWith("-"))
      return args[i];
  }
  return;
}
function noMergeStepReason(cmd, commands, dir, scope, refused, line, known, lenient) {
  if (dir !== null && !known)
    dir = null;
  const remotesOf = (d) => checkoutRemoteRepos(d);
  const checked = (repos, what) => {
    const known = repos.filter((r) => r !== null);
    if (known.length === 0)
      return scope === "unreadable" ? refused(null, what) : lenient ? null : `${what}: the guard can't read which repository this checkout points at, so it is refused. Name it with -R <owner>/<repo>.`;
    return known.map((repo) => refused(repo, what)).find(Boolean) ?? null;
  };
  const text = cmd.args.join(" ");
  const unresolved = (what) => lenient ? null : `${what}: its repository is only known when the command runs, so it is refused. Name the repository literally.`;
  const unplaced = (what) => scope === "unreadable" ? refused(null, what) : lenient ? null : `${what} from a checkout the guard can't read (an earlier command on the line, or a directory it can't place), so it is refused. ${SIMPLE_COMMAND}`;
  const gh = cmd.name === "gh" ? ghArgs(cmd.args) : null;
  if (gh && !lenient && gh.args[0]?.startsWith("-") && /\b(?:merge|sync|api)\b/.test(text))
    return refused(null, "A gh command with options before its subcommand") ?? `A gh command with options before its subcommand may merge, so it is refused while merge-scope.local.json lists repositories. ${SIMPLE_COMMAND}`;
  const ghRepo = assignedValue("GH_REPO", cmd, commands) || undefined;
  if (gh && gh.args[0] === "pr" && gh.args[1] === "merge") {
    const selector = ghMergeSelector(gh.args.slice(2));
    const url = selector !== undefined && GITHUB_REPO_IN_TEXT_RE.test(selector) ? selector : undefined;
    const named = [gh.repo, url, ghRepo].filter((v) => v !== undefined);
    if ([...named, selector ?? ""].some((v) => UNKNOWN_WORD_RE.test(v)))
      return unresolved("Merging a pull request");
    if (named.length === 0 && dir === null)
      return unplaced("Merging a pull request");
    const reason = named.length ? named.map(githubRepoOf).map((r) => refused(r, "Merging a pull request")).find(Boolean) ?? null : checked(remotesOf(dir), "Merging a pull request");
    if (reason)
      return reason;
  }
  const apiClient = gh !== null && gh.args[0] === "api" || HTTP_CLIENTS.has(cmd.name);
  const api = apiClient ? apiMergeTarget(text, ghRepo, dir, remotesOf) : undefined;
  if (api === "unresolved")
    return unresolved("Merging through the API");
  if (api === undefined && apiClient && cmd.args.some((a) => UNKNOWN_WORD_RE.test(a)) && /repos\/\S+?\/(?:pulls\/[^/\s]+\/merge|merges|merge-upstream)\b/.test(line))
    return unresolved("Merging through the API");
  if (api === "unplaced")
    return unplaced("Merging through the API");
  const apiReason = api !== undefined ? checked(api, "Merging through the API") : null;
  if (apiReason)
    return apiReason;
  if (apiClient && GRAPHQL_MERGE_RE.test(text)) {
    const reason = unresolved("Merging through the GraphQL API");
    if (reason)
      return reason;
  }
  if (/(?:^|\/)codex-review\.sh$/.test(cmd.name) && cmd.args[0] === "merge") {
    const assigned = assignedValue("REPO", cmd, commands);
    if (assigned !== undefined && UNKNOWN_WORD_RE.test(assigned))
      return unresolved("Merging a pull request");
    if (assigned === undefined && dir === null)
      return unplaced("Merging a pull request");
    const reason = assigned !== undefined ? refused(githubRepoOf(assigned), "Merging a pull request") : checked(remotesOf(dir), "Merging a pull request");
    if (reason)
      return reason;
  }
  if (cmd.name === "git" && cmd.args[gitSubcommandIndex(cmd.args)] === "push") {
    const relocated = ["GIT_DIR", "GIT_WORK_TREE"].some((name) => assignedValue(name, cmd, commands) !== undefined);
    const pushDir = relocated ? null : gitPushDir(cmd.args, dir);
    const repoOption = cmd.args.slice(gitSubcommandIndex(cmd.args) + 1).map((a, i, rest) => a === "--repo" ? rest[i + 1] : a.startsWith("--repo=") ? a.slice(7) : undefined).find((v) => v !== undefined);
    const positional = gitRemoteArg(pushArgsWithoutValues(cmd.args));
    if (positional === null && repoOption !== undefined && UNKNOWN_WORD_RE.test(repoOption))
      return unresolved("Pushing");
    const remote = positional ?? repoOption ?? null;
    if (remote && UNKNOWN_WORD_RE.test(remote))
      return unresolved("Pushing");
    if (scope === "unreadable")
      return refused(null, "Pushing");
    for (const sub of pushDir ? pushedSubmoduleRepos(cmd.args, pushDir) : []) {
      if (sub === null)
        return unplaced("Pushing submodules");
      if (scope.has(sub))
        return refused(sub, "Pushing submodules");
    }
    if (remote && /^(?:[a-z+]+:\/\/|[^@\s]+@)/i.test(remote) && !/github\.com[/:]/i.test(remote))
      return null;
    const repos = remote && REPO_URL_RE.test(remote) ? [githubRepoOf(remote)] : !pushDir ? [null] : remote ? [checkoutRemoteRepo(pushDir, remote)] : remotesOf(pushDir);
    const branches = pushedBranches(cmd.args, pushDir ? checkoutBranch(pushDir) : null);
    for (const repo of repos) {
      const protectedHere = repo !== null ? scope.get(repo) : undefined;
      if (protectedHere && (branches === null || branches.some((b) => protectedHere.has(b)))) {
        return refused(repo, `Pushing to ${branches === null ? `every branch, or one the guard cannot read. ${SIMPLE_COMMAND}` : branches.join(", ")}`);
      }
      if (repo === null && branches === null)
        return unplaced("Pushing to a branch the guard cannot read");
      if (repo === null && branches !== null && !lenient) {
        const anywhere = [...scope.entries()].find(([, set]) => branches.some((b) => set.has(b)));
        if (anywhere)
          return refused(anywhere[0], `Pushing to ${branches.join(", ")} from a checkout the guard can't place`);
      }
    }
  }
  if (gh && gh.args[0] === "repo" && gh.args[1] === "sync") {
    const destination = gh.args.slice(2).find((a) => !a.startsWith("-") && !["--branch", "-b", "--source", "-s"].includes(gh.args[gh.args.indexOf(a) - 1]));
    if (destination !== undefined && UNKNOWN_WORD_RE.test(destination))
      return unresolved("Syncing a repository");
    const reason = destination !== undefined ? refused(githubRepoOf(destination), "Syncing a repository") : null;
    if (reason)
      return reason;
  }
  return null;
}
var RESPONSE_SECRETS_FILE_ENV = "BOOTSTRAP_RESPONSE_SECRETS_FILE";
var RESPONSE_SECRETS_FILE = "response-secrets.local.json";
var RESPONSE_HOST_RE = /^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/;
var HTTP_CLIENT_WORD_RE = /(?:^|[\s;&|(`'"/])(?:curl|wget|xhs?|https?)(?=$|[\s;&|)`'"])/;
var CLIENT_RUNNERS = new Set(["xargs", "find", "parallel"]);
var OUTPUT_REDIRECTS = new Set([">", ">>", ">|", "&>", "&>>"]);
var DISCARD_TARGETS = new Set(["/dev/null", "/dev/stdout", "/dev/stderr", "/dev/fd/1", "/dev/fd/2"]);
var RESPONSE_WALK_MAX_NODES = 20000;
var RESPONSE_SCRIPT_DEPTH_MAX = 4;
var RESPONSE_SCRIPT_CHARS_MAX = 256000;
function parseResponseSecrets(text) {
  let raw;
  try {
    raw = JSON.parse(text);
  } catch {
    return null;
  }
  const hosts = raw?.hosts;
  if (!Array.isArray(hosts) || !hosts.every((h) => typeof h === "string" && RESPONSE_HOST_RE.test(h.toLowerCase())))
    return null;
  return hosts.map((h) => h.toLowerCase());
}
function currentResponseSecrets() {
  const text = readDeploymentFile(deploymentFilePath(RESPONSE_SECRETS_FILE, RESPONSE_SECRETS_FILE_ENV));
  return text === null || text === "unreadable" ? text : parseResponseSecrets(text) ?? "unreadable";
}
function namesHost(text, host) {
  return new RegExp(`(?<![a-z0-9.-])${escapeRegexLiteral(host)}(?![a-z0-9-]|\\.[a-z0-9])`, "i").test(text);
}
var CLIENT_FILE_OPTIONS = {
  curl: { output: "file", trace: "file", "trace-ascii": "file", "remote-name": "flag", "remote-name-all": "flag", config: "named" },
  wget: { "output-document": "file", "warc-file": "named", execute: "named", config: "named" },
  http: { output: "file", download: "flag" }
};
var CLIENT_SHORT_FILE_OPTIONS = {
  curl: { value: "o", flags: "OK" },
  wget: { value: "O", flags: "e" },
  http: { value: "o", flags: "d" }
};
var CLIENT_SHORT_VALUE_LETTERS = { curl: CURL_VALUE_LETTERS, wget: valueLetters(WGET_OPTIONS), http: valueLetters(HTTPIE_OPTIONS) };
function writesStdout(file) {
  return file === "-" || DISCARD_TARGETS.has(file);
}
function clientOutputFiles(client, args) {
  const name = client === "wget" || client === "curl" ? client : "http";
  const long = CLIENT_FILE_OPTIONS[name];
  const short = CLIENT_SHORT_FILE_OPTIONS[name];
  const files = [];
  let wgetPrints = false;
  let wgetSpider = false;
  const take = (file) => {
    if (!writesStdout(file))
      files.push(file);
    else if (name === "wget")
      wgetPrints = true;
  };
  for (let i = 0;i < args.length; i++) {
    const a = args[i];
    if (a === "--")
      break;
    if (a.startsWith("--")) {
      const eq = a.indexOf("=");
      const flag = (eq >= 0 ? a.slice(2, eq) : a.slice(2)).replace(/^expand-(?=.)/, "");
      if (name === "wget" && flag.length >= 3 && "spider".startsWith(flag))
        wgetSpider = eq < 0 || /^(?:on|yes|1|true)$/i.test(a.slice(eq + 1));
      if (name === "wget" && flag === "no-spider")
        wgetSpider = false;
      const option = flag.length >= 2 ? Object.keys(long).find((o) => o === flag) ?? Object.keys(long).find((o) => o.startsWith(flag)) : undefined;
      if (option === undefined) {
        if (name === "curl" && eq < 0 && CURL_TEXT_OPTIONS.test(`--${flag}`))
          i++;
        continue;
      }
      const kind = long[option];
      const value = kind === "flag" ? "" : eq >= 0 ? a.slice(eq + 1) : args[++i] ?? "";
      if (kind === "file")
        take(value);
      else
        files.push(`<${option}${value ? ` ${value}` : ""}>`);
      continue;
    }
    if (!/^-[^-]/.test(a))
      continue;
    for (let c = 1;c < a.length; c++) {
      if (short.flags.includes(a[c]))
        files.push(`<-${a[c]}>`);
      if (!CLIENT_SHORT_VALUE_LETTERS[name].includes(a[c]))
        continue;
      const value = a.slice(c + 1) || args[++i] || "";
      if (a[c] === short.value)
        take(value);
      break;
    }
  }
  if (name === "wget" && !wgetPrints && !wgetSpider && !files.length)
    files.push("<remote name>");
  return files;
}
function operandsOf(args) {
  const end = args.indexOf("--");
  const before = (end >= 0 ? args.slice(0, end) : args).filter((a) => a === "-" || !a.startsWith("-"));
  return end >= 0 ? [...before, ...args.slice(end + 1)] : before;
}
function lineFileWrites(line, commands) {
  const files = [];
  const pipes = new Set;
  let nodes = 0;
  const seen = new Set;
  const walk = (node) => {
    if (!node || typeof node !== "object" || seen.has(node))
      return true;
    seen.add(node);
    if (++nodes > RESPONSE_WALK_MAX_NODES)
      return false;
    const redirects = node.redirects;
    if (Array.isArray(redirects)) {
      for (const r of redirects) {
        const target = r?.target ? wordValue(r.target) : "";
        if (r?.target?.parts?.length === 1 && r.target.parts[0]?.type === "ProcessSubstitution") {
          pipes.add(target);
          continue;
        }
        const writes = OUTPUT_REDIRECTS.has(r?.operator) || r?.operator === ">&" && !/^(?:\d+|-)$/.test(target) || r?.operator === "<>";
        if (writes)
          files.push(target);
      }
    }
    for (const child of Object.values(node))
      if (!walk(child))
        return false;
    return true;
  };
  let ast;
  try {
    ast = parseShell(line);
  } catch {
    return null;
  }
  if (!walk(ast))
    return null;
  for (const cmd of commands) {
    files.push(...cmd.stdoutFiles ?? []);
    if (cmd.name === "tee" || cmd.name === "sponge")
      files.push(...operandsOf(cmd.args));
    if (cmd.name === "dd")
      files.push(...cmd.args.filter((a) => a.startsWith("of=")).map((a) => a.slice(3)));
    const args = expandedEmitter(cmd)?.args ?? cmd.args;
    if (HTTP_CLIENTS.has(cmd.name))
      files.push(...clientOutputFiles(cmd.name, args));
    if (cmd.name === "wget" && cmd.env?.some((e) => e.startsWith("WGETRC=")))
      files.push("<WGETRC>");
    const at = CLIENT_RUNNERS.has(cmd.name) ? args.findIndex((a) => HTTP_CLIENTS.has(commandName(a))) : -1;
    if (at >= 0)
      files.push(...clientOutputFiles(commandName(args[at]), args.slice(at + 1)));
  }
  return files.filter((f) => !DISCARD_TARGETS.has(f) && !pipes.has(f));
}
function pipedTexts(cmd) {
  const piped = flattenInput(cmd.pipedInput ?? (cmd.pos === undefined ? undefined : cmd.script?.pipedInto.get(cmd.pos)), cmd.script);
  return piped.over ? null : piped.texts;
}
function scriptsRun(cmd) {
  const scripts = [];
  const files = [];
  if (SHELLS.has(cmd.name) || cmd.name === "source" || cmd.name === ".") {
    const script = SHELLS.has(cmd.name) ? shellScript(cmd.name, cmd.args) : null;
    if (script)
      scripts.push({ text: script.text });
    else {
      const piped = pipedTexts(cmd);
      if (piped === null)
        return null;
      scripts.push(...[...cmd.stdinTexts ?? [], ...piped].map((text) => ({ text })));
      files.push(...operandsOf(cmd.args).slice(0, 1), ...SHELLS.has(cmd.name) ? cmd.stdinFiles ?? [] : []);
    }
  }
  const path = cmd.raw.split(/\s+/).map((w) => w.replace(/^['"]|['"]$/g, "")).find((w) => w.includes("/") && commandName(w) === cmd.name);
  if (path)
    files.push(path);
  for (const file of files) {
    const writes = writesTo(file, cmd);
    if (writes === null)
      return null;
    for (const input of writes) {
      const written = flattenInput(input, cmd.script);
      if (written.over)
        return null;
      scripts.push(...written.texts.map((text) => ({ text })));
    }
  }
  if (cmd.name === "eval")
    scripts.push({ text: cmd.args.join(" ") });
  for (const { inner, tail } of execRuns(cmd)) {
    const script = inner && SHELLS.has(inner.name) ? shellScript(inner.name, inner.args) : null;
    if (!script)
      continue;
    const steps = innerSteps(inner, tail);
    if (steps === RUNS_VARIABLE)
      return null;
    scripts.push({ text: script.text, steps });
  }
  return scripts;
}
function lineFetch(line, commands, listed, budget, depth = 0) {
  const fetch = { calls: false, names: false, writes: lineFileWrites(line, commands) };
  for (const cmd of commands) {
    const args = expandedEmitter(cmd)?.args ?? cmd.args;
    if (HTTP_CLIENTS.has(cmd.name) || CLIENT_RUNNERS.has(cmd.name) && args.some((a) => HTTP_CLIENTS.has(commandName(a)))) {
      fetch.calls = true;
      continue;
    }
    const scripts = scriptsRun(cmd);
    if (scripts === null || scripts.length && depth >= RESPONSE_SCRIPT_DEPTH_MAX) {
      fetch.calls = true;
      fetch.writes = null;
      continue;
    }
    for (const { text, steps } of scripts) {
      budget.chars -= text.length;
      const inner = budget.chars < 0 ? null : lineFetch(text, steps ?? extractCommands(text), listed, budget, depth + 1);
      fetch.calls ||= inner?.calls ?? true;
      fetch.names ||= inner?.names ?? false;
      fetch.writes = inner && inner.writes && fetch.writes ? [...fetch.writes, ...inner.writes] : null;
    }
    const unseen = SHELLS.has(cmd.name) && !scripts.length && !operandsOf(cmd.args).length;
    if (unseen && HTTP_CLIENT_WORD_RE.test(line) && listed(line))
      fetch.names = true;
    if (TEXT_EMITTERS.has(cmd.name) || cmd.name === "eval")
      continue;
    const piped = SHELLS.has(cmd.name) ? [] : pipedTexts(cmd);
    const expanded = expandedEmitter(cmd);
    const run = new Set(scripts.map((s) => s.text));
    const data = [...args, ...cmd.args, ...expanded?.stdinTexts ?? [], ...cmd.stdinTexts ?? [], ...piped ?? []].filter((t) => !run.has(t)).join(`
`);
    if (piped === null || expanded === null || HTTP_CLIENT_WORD_RE.test(data) && listed(data))
      fetch.names = true;
  }
  return fetch;
}
function responseSecretsReason(commands, line) {
  const scope = currentResponseSecrets();
  if (scope === null)
    return null;
  const named = [line, ...commands.flatMap((c) => c.args)].join(`
`);
  const host = scope === "unreadable" ? "an API" : scope.find((h) => namesHost(named, h));
  if (!host)
    return null;
  const listed = (text) => scope === "unreadable" || scope.some((h) => namesHost(text, h));
  const fetch = lineFetch(line, commands, listed, { chars: RESPONSE_SCRIPT_CHARS_MAX });
  if (!fetch.calls && !fetch.names)
    return null;
  const writes = fetch.writes;
  if (writes !== null && writes.length === 0)
    return null;
  const what = writes === null ? "its file writes cannot all be read" : `it writes ${[...new Set(writes)].slice(0, 3).join(", ")}`;
  const why = scope === "unreadable" ? `${RESPONSE_SECRETS_FILE} can't be read, so every HTTP response is treated as carrying credentials until it's fixed` : `responses from ${host} can carry live credentials (${RESPONSE_SECRETS_FILE})`;
  const fix = `Read the response in memory and print only the fields you need, e.g. \`curl -s <url> | jq '[.items[] | {id, name}]' 2>/dev/null\`. ` + `Write any file in a separate command that does not call the API.`;
  if (fetch.calls)
    return `Refused: this line calls ${host} and ${what}; ${why}. ${fix}`;
  return `Refused: this line names ${host} and an HTTP client where the guard can't tell a call from text, and ${what}; ${why}. ` + `To write a note about the call, use the file tool (Write or Edit), not the shell. To fetch, ${fix.charAt(0).toLowerCase()}${fix.slice(1)}`;
}
var SEND_SCOPE_FILE_ENV = "BOOTSTRAP_SEND_SCOPE_FILE";
var SEND_SCOPE_FILE = "send-scope.local.json";
var SLACK_READ_METHOD = /^(?:(?:[a-z][A-Za-z]*\.)+(?:list|info|history|replies|members|get|getPermalink|getPresence|lookupByEmail|getUploadURLExternal)|search\.[a-z]+|auth\.test|users\.conversations|conversations\.open)$/;
var SLACK_API_BASE = /slack\.com\.?(?::\d+)?\/+api|\$\{?[A-Za-z0-9_]*slack[A-Za-z0-9_]*(?:[%#:/^,][^}\s]*)?\}?(?=["']?\/)/gi;
var SLACK_METHOD_AFTER = /^["']?(?:\/api)?\/([A-Za-z]+(?:\.[A-Za-z]+)+)(?=$|[\s"'?#&;|)<>,\\\]])/;
var SLACK_PLACEHOLDER_AFTER = /^\/+(?:<[^<>\s]*>|\.\.\.|\u2026)/;
var SLACK_API_PATH = /^(?:--request-target=)?\/api\/([A-Za-z]+(?:\.[A-Za-z]+)+)$/;
var SLACK_USER_TOKEN = /(?<![\w.])xoxp-[A-Za-z0-9][A-Za-z0-9-]*|\$\{?[A-Za-z0-9_]*user[A-Za-z0-9_]*token/i;
var SLACK_VARIABLE = /\$\{?[A-Za-z0-9_]*slack[A-Za-z0-9_]*(?:[:%#^,][^}]*\})?\}?/gi;
var PROGRAM_NAMES = /^(?:python\d*(?:\.\d+)?|node(?:js)?|ruby|perl|php|bun|deno|bash|sh|zsh|dash|ksh)$/;
var SLACK_POSITIONAL_METHOD = /^(?:\/api)?\/\$(?:\{([1-9])\}|([1-9]))(?=$|[\s?#&;|)<>,\]\/])/;
var LITERAL_METHOD = /^[A-Za-z]+(?:\.[A-Za-z]+)+$/;
var PAYLOAD_EXTENSIONS = new Set([".json", ".txt"]);
var SLACK_TEXT_MAX_CHARS = 1000;
function parseSendScope(text) {
  let raw;
  try {
    raw = JSON.parse(text);
  } catch {
    return null;
  }
  const slack = raw?.slack;
  const isName = (x) => typeof x === "string" && /^[A-Za-z0-9._-]{1,128}$/.test(x);
  if (!slack || typeof slack !== "object" || Array.isArray(slack))
    return null;
  const entries = (v, people) => {
    const list = v === undefined ? [] : Array.isArray(v) ? v : null;
    const ids = list?.map((entry) => {
      if (isName(entry))
        return entry;
      const { id, person, ...rest } = entry && typeof entry === "object" && !Array.isArray(entry) ? entry : {};
      if (!isName(id) || !isName(person) || Object.keys(rest).length)
        return null;
      people[id] = person;
      return id;
    });
    return ids && ids.every(isName) ? ids : null;
  };
  const people = {};
  const workgroupPeople = {};
  const workgroups = entries(slack.workgroups, workgroupPeople);
  const onecliAgents = entries(slack.onecliAgents, people);
  if (!workgroups || !onecliAgents)
    return null;
  if (slack.operator !== undefined && !isName(slack.operator))
    return null;
  return { slack: { workgroups, onecliAgents, people, workgroupPeople, ...slack.operator !== undefined ? { operator: slack.operator } : {} } };
}
function currentSendScope() {
  const text = readDeploymentFile(deploymentFilePath(SEND_SCOPE_FILE, SEND_SCOPE_FILE_ENV));
  return text === null || text === "unreadable" ? text : parseSendScope(text) ?? "unreadable";
}
function lineAssignment(command, ast, name, at) {
  const values = new Set;
  const re = new RegExp(`(?:^|[\\s;&|(])${name}=(?:'([^']*)'|"([^"$\`\\\\]*)"|([^\\s;&|()'"$\`\\\\]*))(?=$|[\\s;&|)])`, "g");
  let literal = 0;
  for (const m of command.matchAll(re)) {
    values.add(m[1] ?? m[2] ?? m[3] ?? "");
    literal++;
  }
  const [value] = values;
  const assigned = command.match(new RegExp(`(?:^|[\\s;&|(])${name}=`, "g"))?.length ?? 0;
  if (values.size !== 1 || literal !== assigned || !/^[A-Za-z0-9._-]{1,128}$/.test(value))
    return null;
  return !setsOtherwise(ast, name) && assignedBefore(ast, name, at) ? value : null;
}
function setsOtherwise(ast, name) {
  const seen = new Set;
  const walk = (node, depth) => {
    if (!node || typeof node !== "object" || seen.has(node) || depth > 200)
      return false;
    seen.add(node);
    if ((node.type === "For" || node.type === "Select") && node.name?.text === name)
      return true;
    if (node.type === "Assignment" && node.name === name && (node.append || node.index !== undefined))
      return true;
    if (node.type === "Command" && ["read", "unset", "mapfile", "readarray", "getopts", "printf", "let"].includes(node.name?.text) && (node.suffix ?? []).some((w) => typeof w?.text === "string" && (w.text === name || w.text.startsWith(`${name}=`) || w.text.startsWith(`${name}[`))))
      return true;
    return Object.entries(node).some(([key, child]) => key !== "parent" && walk(child, depth + 1));
  };
  return walk(ast, 0);
}
function assignedBefore(ast, name, at) {
  const assigns = (node) => {
    if (node?.type !== "Command")
      return false;
    if (!node.name)
      return (node.prefix ?? []).some((p) => p?.name === name);
    return ["export", "declare", "typeset", "readonly", "local"].includes(node.name.text) && (node.suffix ?? []).some((w) => typeof w?.text === "string" && w.text.startsWith(`${name}=`));
  };
  for (const statement of ast?.commands ?? []) {
    const node = statement?.command;
    if (statement.pos <= at && at < statement.end) {
      if (node?.type !== "AndOr")
        return false;
      const parts = node.commands ?? [];
      const k = parts.findIndex((p) => p.pos <= at && at < p.end);
      return k > 0 && (node.operators ?? []).slice(0, k).every((op) => op === "&&") && parts.slice(0, k).some(assigns);
    }
    if (statement.pos > at)
      return false;
    if (!statement.background && (assigns(node) || node?.type === "AndOr" && assigns(node.commands?.[0])))
      return true;
  }
  return false;
}
function agentValue(command, ast, word, at) {
  if (!/[$\x60\\]/.test(word))
    return word.replace(/^(['"])(.*)\1$/, "$2");
  const variable = /^"?\$(?:\{([A-Za-z_]\w*)\}|([A-Za-z_]\w*))"?$/.exec(word);
  return variable ? lineAssignment(command, ast, variable[1] ?? variable[2], at) : null;
}
function onecliSelectors(command, ast) {
  const out = [];
  const seen = new Set;
  const walk = (node, depth) => {
    if (!node || typeof node !== "object" || seen.has(node) || depth > 200)
      return;
    seen.add(node);
    if (node.type === "Command" && typeof node.end === "number") {
      const words = [node.name, ...node.suffix ?? []].filter((w) => w && typeof w.pos === "number" && typeof w.text === "string").map((w) => ({ text: w.text, value: typeof w.value === "string" ? w.value : w.text, pos: w.pos }));
      for (let i = 0;i + 1 < words.length; i++) {
        if (commandName(words[i].value) !== "onecli" || words[i + 1].value !== "run")
          continue;
        const selector = { pos: words[i].pos, end: node.end, agent: null, dryRun: false };
        for (let j = i + 2;j < words.length; j++) {
          const { value, text } = words[j];
          if (value === "--")
            break;
          if (value === "--dry-run")
            selector.dryRun = true;
          else if (value === "--gateway")
            j++;
          else if (value === "--agent" || value.startsWith("--agent=")) {
            const raw = value === "--agent" ? words[++j]?.text ?? "" : text.slice(text.indexOf("=") + 1);
            const agent = agentValue(command, ast, raw, words[j]?.pos ?? node.end);
            if (agent === null)
              selector.unresolved = raw.replace(/^(['"])(.*)\1$/, "$2");
            else
              selector.agent = agent;
          } else if (!value.startsWith("-"))
            break;
        }
        out.push(selector);
      }
    }
    for (const [key, child] of Object.entries(node))
      if (key !== "parent")
        walk(child, depth + 1);
  };
  walk(ast, 0);
  return out;
}
function gatedSlackPosts(command, workgroupId = process.env.NANOCLAW_WORKGROUP_ID) {
  const at = [];
  let line = "";
  for (const [i, ch] of [...command].entries()) {
    if (ch === "'" || ch === '"' || ch === "\\")
      continue;
    at.push(i);
    line += ch;
  }
  const configured = /(?:^|\s)(?:-[^-\s]*K|--(?:expand-)?conf)/.test(line) && /(?:^|[\s/(])curl(?:\s|$)/.test(line);
  if (!/slack/i.test(line) && !configured)
    return [];
  const scope = currentSendScope();
  if (scope === null)
    return [];
  const session = scope === "unreadable" || workgroupId !== undefined && scope.slack.workgroups.includes(workgroupId);
  const userToken = SLACK_USER_TOKEN.test(command);
  if (!session && !userToken && !/onecli/.test(line))
    return [];
  const listed = (agent) => scope === "unreadable" || scope.slack.onecliAgents.includes(agent);
  const anyListed = scope === "unreadable" || scope.slack.onecliAgents.length > 0;
  let commands = [];
  try {
    parseShell(command);
    commands = extractCommands(command);
  } catch {
    commands = [];
  }
  const ast = commands[0]?.script?.ast;
  const selectors = onecliSelectors(command, ast);
  const nodes = lineCommandNodes(command, ast);
  const within = (spans, offset) => spans.some(([s, e]) => s <= offset && offset < e);
  const judge = (s) => s.dryRun ? undefined : s.unresolved !== undefined ? session || anyListed ? { agent: s.unresolved, literal: false } : undefined : s.agent !== null ? listed(s.agent) ? { agent: s.agent, literal: true } : undefined : session ? { agent: null, literal: false } : undefined;
  const judgeText = (value) => {
    if (!value.startsWith("$"))
      return listed(value) ? { agent: value, literal: true } : undefined;
    return session || anyListed ? { agent: value, literal: false } : undefined;
  };
  const held = (xs) => xs.filter((x) => x !== undefined);
  const unsure = (xs) => new Set(xs.map((x) => x.agent)).size > 1 ? xs.map((x) => ({ ...x, literal: false })) : xs;
  const words = shellWords(command);
  const assignments = lineAssignments(command, words);
  let fns;
  const identitiesAt = (offset, depth = 0) => {
    const sessionOwn = session ? [{ agent: null, literal: false }] : [];
    if (offset === undefined)
      return unsure([...held(selectors.map(judge)), ...sessionOwn]);
    const own = selectors.filter((s) => s.pos <= offset && offset < s.end).sort((a, b) => a.end - a.pos - (b.end - b.pos))[0];
    if (own)
      return held([judge(own)]);
    const assigned = assignments.filter((v) => v.start <= offset && offset < v.end).sort((a, b) => a.end - a.start - (b.end - b.start))[0];
    if (assigned && depth < 4) {
      const uses = [...command.matchAll(new RegExp(`\\$\\{?${assigned.name}(?!\\w)`, "g"))].map((m) => m.index).filter((at) => at < assigned.start || at >= assigned.end);
      if (uses.length)
        return unsure(uses.flatMap((at) => identitiesAt(at, depth + 1)));
    }
    fns ??= lineFunctions(command);
    const called = fns.find((f) => nodes.some((n) => n.name === f.name && !(f.pos <= n.pos && n.pos < f.end) && within(n.spans, offset)) || f.callSpans.some(([s, e]) => s <= offset && offset < e));
    const inner = called ? selectors.filter((s) => called.pos <= s.pos && s.pos < called.end) : [];
    if (inner.length)
      return unsure(held(inner.map(judge)));
    const program = nodes.filter((n) => n.program && within(n.spans, offset)).sort((a, b) => a.end - a.pos - (b.end - b.pos))[0];
    const passed = program ? program.spans.flatMap(([s, e]) => programAgents(command.slice(s, e))) : [];
    if (passed.length)
      return unsure(held(passed.map(judgeText)));
    return sessionOwn;
  };
  const identitiesFor = (offset) => {
    const ids = identitiesAt(offset);
    return ids.length || !userToken ? ids : [{ agent: null, literal: false, userToken: true }];
  };
  const data = [];
  const targets = clientSlackTargets(command, undefined, 0, data);
  data.push(...inertSpans(command));
  const inData = (offset) => data.some(([s, e]) => s <= offset && offset < e);
  const holdsBase = (a) => /^https?:\/\/(?:[a-z0-9-]+\.)?slack\.com\.?(?::\d+)?\/+api\/*$/i.test(command.slice(a.start, a.end).replace(/^[A-Za-z_]\w*(?:\[[^\]=]*\])?\+?=/, "").replace(/['"]/g, ""));
  const useSiteMethods = (start, baseEnd) => {
    const a = assignments.find((v) => v.start <= start && start < v.end);
    if (!a || command.slice(baseEnd, a.end).replace(/['"/]/g, "") !== "")
      return;
    const uses = [...command.matchAll(new RegExp(String.raw`\$\{${a.name}(?:[^}]*)\}|\$${a.name}(?![A-Za-z0-9_])`, "g"))].filter((u) => (u.index < a.start || u.index >= a.end) && !inData(u.index));
    const slashed = command.slice(baseEnd, a.end).includes("/");
    const joined = (rest) => slashed && !rest.startsWith("/") ? `/${rest}` : rest;
    if (uses.length)
      return uses.map((u) => SLACK_METHOD_AFTER.exec(joined(command.slice(u.index + u[0].length).replace(/^["']+/, "")))?.[1]);
    const statement = command.slice(0, a.start).split(/[;&|(\n]/).pop() ?? "";
    const prefixesCommand = /^[ \t]*[^\s;&|)]/.test(command.slice(a.end)) && !/^[ \t]*[A-Za-z_]\w*\+?=/.test(command.slice(a.end));
    const exported = /\b(?:export|env|declare|typeset|readonly|local)\b/.test(statement) || prefixesCommand || /\bset\s+(?:-\w*a|-o\s+allexport)\b/.test(command) || new RegExp(String.raw`\bexport\b[^;&|\n]*\b${a.name}\b`).test(command);
    return exported ? undefined : [];
  };
  const posts = [];
  let named = false;
  for (const m of line.matchAll(SLACK_API_BASE)) {
    if (inData(at[m.index]))
      continue;
    const end = m.index + m[0].length;
    if (SLACK_PLACEHOLDER_AFTER.test(line.slice(end)))
      continue;
    named = true;
    const after = SLACK_METHOD_AFTER.exec(line.slice(end));
    const resolved = after ? undefined : useSiteMethods(at[m.index], at[end - 1] + 1);
    if (resolved?.every((r) => r !== undefined && SLACK_READ_METHOD.test(r)))
      continue;
    const method = after?.[1] ?? resolved?.find((r) => r !== undefined && !SLACK_READ_METHOD.test(r));
    if (method !== undefined && SLACK_READ_METHOD.test(method))
      continue;
    const identities = identitiesFor(at[m.index]);
    if (!identities.length)
      continue;
    const param = method === undefined ? SLACK_POSITIONAL_METHOD.exec(line.slice(end)) : null;
    if (param) {
      fns ??= lineFunctions(command);
      const fn = fns.filter((f) => f.pos < at[m.index] && at[m.index] < f.end).sort((a, b) => a.end - a.pos - (b.end - b.pos))[0];
      const given = fn?.methods(Number(param[1] ?? param[2]));
      if (given) {
        const write = given.find((g) => !SLACK_READ_METHOD.test(g));
        if (write === undefined)
          continue;
        for (const { agent, literal, userToken: token } of identities)
          posts.push({ method: write, onecliAgent: agent, literal, ...token ? { userToken: true } : {}, why: `the line calls Slack's ${code(write)} through ${code(fn.name)}` });
        continue;
      }
    }
    for (const { agent, literal, userToken: token } of identities) {
      posts.push({
        method: method ?? "unknown",
        onecliAgent: agent,
        literal,
        ...token ? { userToken: true } : {},
        why: method !== undefined ? `the line calls Slack's ${code(method)}` : `the line names ${code(clip(m[0], 40))} with a method the shell fills in`
      });
    }
  }
  for (const target of targets) {
    const name = /^\$\{?([A-Za-z_]\w*)/.exec(target.variable)?.[1];
    if (name !== undefined && assignments.some((a) => a.name === name && holdsBase(a)))
      continue;
    named = true;
    for (const { agent, literal, userToken: token } of identitiesFor(target.at)) {
      posts.push({ method: "unknown", onecliAgent: agent, literal, ...token ? { userToken: true } : {}, why: `the line sends to ${code(clip(target.variable, 40))} in ${code(clip(target.word, 60))}` });
    }
  }
  for (const word of named ? words : []) {
    if (inData(word.start))
      continue;
    const method = SLACK_API_PATH.exec(word.value)?.[1];
    if (method === undefined || SLACK_READ_METHOD.test(method))
      continue;
    for (const { agent, literal, userToken: token } of identitiesFor(word.start))
      posts.push({ method, onecliAgent: agent, literal, ...token ? { userToken: true } : {}, why: `the line names Slack's ${code(method)}` });
  }
  for (const cmd of configured ? commands.filter((c) => c.name === "curl") : []) {
    if (!parseOptions(cmd.args, CURL_OPTIONS).options.some(([name]) => name === "config"))
      continue;
    const offset = cmd.pos ?? (offsetsOf(command, cmd.raw).length === 1 ? offsetsOf(command, cmd.raw)[0] : undefined);
    for (const { agent, literal, userToken: token } of identitiesFor(offset))
      posts.push({ method: "unknown", onecliAgent: agent, literal, ...token ? { userToken: true } : {}, why: "the line runs curl with a config file the guard does not read" });
  }
  return posts;
}
function shellWords(command) {
  const out = [];
  let quote = null;
  let start = -1;
  let value = "";
  let i = 0;
  const close = () => {
    if (start >= 0)
      out.push({ start, end: i, value });
    start = -1;
    value = "";
  };
  for (;i < command.length; i++) {
    const ch = command[i];
    if (ch === "\\" && command[i + 1] === `
` && quote !== "'") {
      i++;
      continue;
    }
    if (quote) {
      if (ch === quote)
        quote = null;
      else if (ch === "\\" && quote === '"' && i + 1 < command.length)
        value += command[++i];
      else
        value += ch;
      continue;
    }
    if (/[\s;&|()<>]/.test(ch)) {
      close();
      continue;
    }
    if (start < 0)
      start = i;
    if (ch === "'" || ch === '"')
      quote = ch;
    else if (ch === "\\" && i + 1 < command.length)
      value += command[++i];
    else
      value += ch;
  }
  close();
  return out;
}
function shellScripts(text) {
  let ast;
  try {
    ast = parseShell(text);
  } catch {
    return { data: [], ran: new Set };
  }
  const runner = (word) => SHELLS.has(basename2(word)) || ["ssh", "su", "source", "."].includes(basename2(word));
  const wordsOf = (node) => [node.name, ...node.suffix ?? []].filter(Boolean).map((w) => String(w.value ?? w.text ?? ""));
  const bodies = [];
  const ran = new Set;
  const seen = new Set;
  const command = (node, piped) => {
    seen.add(node);
    const words = wordsOf(node);
    const at = words.findIndex((w) => runner(w) || w === "source" || w === ".");
    if (at >= 0) {
      for (const w of words.slice(at + 1))
        if (!w.startsWith("-"))
          ran.add(basename2(w));
    }
    if (words[0]?.includes("/"))
      ran.add(basename2(words[0]));
    const writes = [
      ...(node.redirects ?? []).filter((r) => [">", ">>", ">|"].includes(r?.operator)).map((r) => basename2(String(r.target?.value ?? ""))),
      ...basename2(words[0] ?? "") === "tee" ? words.slice(1).filter((w) => !w.startsWith("-")).map((w) => basename2(w)) : []
    ];
    for (const r of node.redirects ?? []) {
      if (r?.operator !== "<<" && r?.operator !== "<<-" || typeof r.content !== "string" || !r.content)
        continue;
      const start = text.indexOf(r.content, node.end);
      if (start >= 0)
        bodies.push({ start, end: start + r.content.length, expands: !r.heredocQuoted, runs: piped || words.some(runner), writes });
    }
  };
  const walk = (node, depth) => {
    if (!node || typeof node !== "object" || seen.has(node) || depth > 200)
      return;
    if (node.type === "Pipeline") {
      const parts = node.commands ?? [];
      parts.forEach((part, k) => {
        if (part?.type === "Command")
          command(part, parts.slice(k + 1).some((later) => later?.type === "Command" && wordsOf(later).some(runner)));
      });
    } else if (node.type === "Command")
      command(node, false);
    seen.add(node);
    for (const [key, child] of Object.entries(node))
      if (key !== "parent")
        walk(child, depth + 1);
  };
  walk(ast, 0);
  return { data: bodies.filter((b) => !b.runs && !b.writes.some((w) => ran.has(w))), ran };
}
var WORD_RUNNERS = new Set([
  "eval",
  "source",
  ".",
  "xargs",
  "parallel",
  "sem",
  "find",
  "watch",
  "ssh",
  "su",
  "doas",
  "flock",
  "script",
  "docker",
  "podman",
  "kubectl",
  "npx",
  "bunx",
  "uvx",
  "pipx",
  "npm",
  "make",
  "awk",
  "gawk",
  "mawk",
  "sed",
  "read",
  "mapfile",
  "readarray",
  "declare",
  "typeset",
  "local",
  "export",
  "readonly",
  "let",
  "alias",
  "trap"
]);
function inertSpans(text, depth = 0) {
  let ast;
  try {
    ast = parseShell(text);
  } catch {
    return [];
  }
  const commands = [];
  const functions = new Set;
  const ran = new Set;
  const names = (s) => {
    for (const m of s.matchAll(/[^\s'"`$(){};|&<>=@,]+/g))
      ran.add(basename2(m[0]));
  };
  const collect = (node, d) => {
    if (!node || typeof node !== "object" || d > 200)
      return;
    if (node.type === "Command")
      commands.push(node);
    if (node.type === "Function" && typeof node.name?.text === "string")
      functions.add(node.name.text);
    for (const [key, child] of Object.entries(node))
      if (key !== "parent")
        collect(child, d + 1);
  };
  collect(ast, 0);
  const nameOf = (node) => shellUnquote(String(node.name?.text ?? ""));
  const live = (node) => {
    const written = nameOf(node);
    if (written === "" || /[/$`]/.test(written) || functions.has(written))
      return true;
    const { name, args } = stripWrappers(written, (node.suffix ?? []).map((w) => shellUnquote(String(w?.text ?? ""))));
    return WRAPPERS.has(name) || functions.has(name) || HTTP_CLIENTS.has(name) || SHELLS.has(name) || PROGRAM_NAMES.test(name) || WORD_RUNNERS.has(name) || name === "printf" && args.some((a) => /^-[^-]*v/.test(a));
  };
  const holdsLive = (node, d = 0) => !!node && typeof node === "object" && d < 200 && (node.type === "Command" && live(node) || Object.entries(node).some(([key, child]) => key !== "parent" && holdsLive(child, d + 1)));
  for (const node of commands)
    if (live(node))
      for (const w of [node.name, ...node.suffix ?? []])
        names(String(w?.text ?? ""));
  const inputs = (node, d) => {
    if (!node || typeof node !== "object" || d > 200)
      return;
    for (const r of Array.isArray(node.redirects) ? node.redirects : [])
      if (r?.operator === "<" && holdsLive(node))
        names(String(r.target?.text ?? ""));
    for (const [key, child] of Object.entries(node))
      if (key !== "parent")
        inputs(child, d + 1);
  };
  inputs(ast, 0);
  const writesRan = (node) => (Array.isArray(node.redirects) ? node.redirects : []).some((r) => [">", ">>", ">|", "&>", "&>>"].includes(r?.operator) && ran.has(basename2(shellUnquote(String(r.target?.text ?? "")))));
  const sink = (node) => node?.type === "Command" && !live(node) && !(basename2(nameOf(node)) === "tee" && (node.suffix ?? []).some((w) => ran.has(basename2(shellUnquote(String(w?.text ?? ""))))));
  const spans = [];
  const mark = (start, end, word) => {
    let at = start;
    for (const [s, e] of substitutionRanges(text.slice(start, end), word)) {
      spans.push([at, start + s]);
      if (depth < 3)
        for (const [a, b] of inertSpans(text.slice(start + s, start + e), depth + 1))
          spans.push([start + s + a, start + s + b]);
      at = start + e;
    }
    spans.push([at, end]);
  };
  const walk = (node, flows, d) => {
    if (!node || typeof node !== "object" || d > 200)
      return;
    if (node.type === "Function" || writesRan(node))
      flows = true;
    if (node.type === "Pipeline" && Array.isArray(node.commands)) {
      node.commands.forEach((part, k) => walk(part, flows || !node.commands.slice(k + 1).every(sink), d + 1));
      return;
    }
    if (node.type === "Command" && !flows && !live(node)) {
      for (const w of node.suffix ?? [])
        if (typeof w?.pos === "number" && typeof w?.end === "number")
          mark(w.pos, w.end, true);
      for (const r of node.redirects ?? []) {
        if (r?.operator !== "<<" && r?.operator !== "<<-" || typeof r.content !== "string" || !r.content)
          continue;
        const start = text.indexOf(r.content, node.end);
        if (start < 0)
          continue;
        if (r.heredocQuoted)
          spans.push([start, start + r.content.length]);
        else
          mark(start, start + r.content.length, false);
      }
    }
    for (const [key, child] of Object.entries(node))
      if (key !== "parent")
        walk(child, flows, d + 1);
  };
  walk(ast, false, 0);
  return spans.filter(([s, e]) => e > s);
}
function splitsIntoWords(raw) {
  let quote = null;
  for (let i = 0;i < raw.length; i++) {
    const ch = raw[i];
    if (quote === "'") {
      if (ch === "'")
        quote = null;
    } else if (ch === "\\")
      i++;
    else if (quote === '"') {
      if (ch === '"')
        quote = null;
      else if (ch === "$" && /^\$(?:@|\{[!#]?@|\{!?[A-Za-z_]\w*\[@\])/.test(raw.slice(i)))
        return true;
    } else if (ch === "'" || ch === '"')
      quote = ch;
    else if (ch === "`" || ch === "$" && /[A-Za-z_{(@*#?!$0-9-]/.test(raw[i + 1] ?? ""))
      return true;
  }
  return false;
}
var COMMAND_BREAK = /[;|()\n]|(?<![<>])&(?!>)/;
function clientSlackTargets(line, base, depth = 0, spans) {
  const found = [];
  const inner = (script, at) => {
    if (depth < 3 && HTTP_CLIENT_WORD_RE.test(script))
      found.push(...clientSlackTargets(script, base ?? at, depth + 1));
  };
  const { data, ran } = shellScripts(line);
  let text = line;
  for (const body of data) {
    text = text.slice(0, body.start) + text.slice(body.start, body.end).replace(/[^\n]/g, " ") + text.slice(body.end);
    if (body.expands)
      for (const s of substitutionSpans(line.slice(body.start, body.end)))
        inner(s, body.start);
  }
  const words = shellWords(text);
  const slackVariable = (value) => [...value.matchAll(SLACK_VARIABLE)].find((v) => value[v.index + v[0].length] !== "/")?.[0];
  const values = new Map;
  const define = (name, array, parts) => values.set(name, [...values.get(name) ?? [], { array, parts }]);
  for (const a of lineAssignments(text, words)) {
    const parts = shellWords(text.slice(a.start, a.end));
    const array = text[a.start + parts[0].end] === "(";
    define(a.name, array, array ? parts.slice(1).map((p) => ({ value: p.value, raw: text.slice(a.start + p.start, a.start + p.end) })) : [{ value: parts[0].value.slice(parts[0].value.indexOf("=") + 1), raw: "" }]);
  }
  for (const [i, w] of words.entries()) {
    if (w.value !== "for" || !/^[A-Za-z_]\w*$/.test(words[i + 1]?.value ?? "") || words[i + 2]?.value !== "in")
      continue;
    for (let k = i + 3;k < words.length && !COMMAND_BREAK.test(text.slice(words[k - 1].end, words[k].start)); k++) {
      define(words[i + 1].value, false, [{ value: words[k].value, raw: "" }]);
    }
  }
  let fns;
  const passed = (arg) => {
    const p = /^\$(?:([1-9])|\{([1-9])\}|[@*]|\{[@*](?::([1-9]))?\})$/.exec(arg.value);
    if (!p || base !== undefined)
      return [];
    fns ??= lineFunctions(text);
    const fn = fns.filter((f) => f.pos <= arg.at && arg.at < f.end).sort((x, y) => x.end - x.pos - (y.end - y.pos))[0];
    const n = Number(p[1] ?? p[2] ?? 0);
    const from = n ? n - 1 : Number(p[3] ?? 1) - 1;
    return (fn?.calls ?? []).map((call) => call.args.slice(from, n ? n : undefined).map((value, k) => ({ value, raw: arg.raw.startsWith('"') ? call.words[from + k] ?? arg.raw : arg.raw, at: call.at })));
  };
  const expand = (arg, level) => {
    const ref = /^\$\{?([A-Za-z_]\w*)(?:\[([^\]]*)\])?\}?$/.exec(arg.value);
    const defs = ref && level < 4 ? values.get(ref[1]) ?? [] : [];
    const every = ref?.[2] === "@" || ref?.[2] === "*";
    const choices = [
      ...defs.flatMap((def) => def.array && !every ? def.parts.map((p) => [{ value: p.value, raw: arg.raw, at: arg.at }]) : [def.parts.map((p) => ({ value: p.value, raw: def.array && arg.raw.startsWith('"') ? p.raw : arg.raw, at: arg.at }))]),
      ...passed(arg)
    ];
    if (!choices.length)
      return [[arg]];
    const slackish = (value, level) => slackVariable(value) !== undefined || level < 4 && [...value.matchAll(/\$\{?([A-Za-z_]\w*)/g)].some((m) => (values.get(m[1]) ?? []).some((def) => def.parts.some((p) => slackish(p.value, level + 1))));
    choices.sort((x, y) => Number(y.some((e) => slackish(e.value, 0))) - Number(x.some((e) => slackish(e.value, 0))));
    return choices.flatMap((elements) => {
      let out = [[]];
      for (const e of elements)
        out = out.flatMap((o) => expand(e, level + 1).map((x) => [...o, ...x])).slice(0, 16);
      return out;
    }).slice(0, 16);
  };
  const read = (client, args) => {
    let variants = [[]];
    for (const a of args)
      variants = variants.flatMap((v) => expand(a, 0).map((x) => [...v, ...x])).slice(0, 16);
    for (const variant of variants) {
      const slots = new Set(clientUrlSlots(client, variant.map((a) => a.value)));
      const blind = variant.findIndex((a) => splitsIntoWords(a.raw));
      const hit = variant.find((a, i) => (slots.has(i) || blind >= 0 && i > blind) && slackVariable(a.value) !== undefined);
      if (hit)
        return { at: base ?? hit.at, variable: slackVariable(hit.value), word: hit.value };
    }
    return;
  };
  let command = [];
  const flush = () => {
    const name = (value) => commandName(value.replace(/^[^\x60]*\x60/, ""));
    const at = command.findIndex((w) => !w.target && HTTP_CLIENTS.has(name(w.value)));
    const hit = at < 0 ? undefined : read(name(command[at].value), command.slice(at + 1).filter((w) => !w.target).map((w) => ({ value: w.value, raw: text.slice(w.start, w.end), at: w.start })));
    if (hit)
      found.push(hit);
    if (spans && at >= 0) {
      const client = name(command[at].value);
      const argWords = command.slice(at + 1).filter((w) => !w.target);
      const argValues = argWords.map((w) => w.value);
      const known = (k) => !argWords.slice(0, k).some((w) => splitsIntoWords(text.slice(w.start, w.end)));
      const slots = new Set(clientUrlSlots(client, argValues));
      const parsed = parseOptions(argValues, CLIENT_OPTIONS[client]);
      const held = [
        ...parsed.options.filter(([option, value]) => value !== undefined && option !== "url" && option !== "request-target").map(([, , k]) => k),
        ...client === "curl" || client === "wget" ? [] : parsed.operandAt.filter((k) => !slots.has(k))
      ];
      for (const k of held)
        if (argWords[k] && known(k))
          spans.push([argWords[k].start, argWords[k].end]);
    }
    const args = command.filter((w) => !w.target);
    const shell = args.findIndex((w) => SHELLS.has(name(w.value)));
    const script = shell < 0 ? null : shellScript(name(args[shell].value), args.slice(shell + 1).map((w) => w.value));
    if (script)
      inner(script.text, args[shell + script.rest].start);
    const evaluated = args.findIndex((w) => name(w.value) === "eval");
    if (evaluated >= 0)
      inner(args.slice(evaluated + 1).map((w) => w.value).join(" "), args[evaluated].start);
    const remote = args.findIndex((w) => name(w.value) === "ssh");
    if (remote >= 0)
      for (const w of args.slice(remote + 1))
        inner(w.value, w.start);
    const su = args.findIndex((w) => name(w.value) === "su");
    if (su >= 0) {
      const rest = args.slice(su + 1);
      for (const [option, value, at] of parseOptions(rest.map((w) => w.value), SU_OPTIONS).options) {
        if ((option === "command" || option === "session-command") && value !== undefined)
          inner(value, rest[at].start);
      }
    }
    const watched = args.findIndex((w) => name(w.value) === "watch");
    if (watched >= 0) {
      const rest = args.slice(watched + 1);
      const { operandAt } = parseOptions(rest.map((w) => w.value), WATCH_OPTIONS, true);
      if (operandAt.length)
        inner(operandAt.map((k) => rest[k].value).join(" "), rest[operandAt[0]].start);
    }
    if (command.some((w) => w.writes && ran.has(basename2(w.value))))
      for (const w of args.slice(1))
        inner(w.value, w.start);
    for (const w of command)
      for (const s of substitutionSpans(withoutSingleQuoted(text.slice(w.start, w.end))))
        inner(s, w.start);
    command = [];
  };
  for (const [i, word] of words.entries()) {
    const gap = i ? text.slice(words[i - 1].end, word.start).replace(/\\\n/g, "") : "";
    if (COMMAND_BREAK.test(gap))
      flush();
    const target = !COMMAND_BREAK.test(gap) && /[<>]/.test(gap);
    command.push({ ...word, target, writes: target && gap.includes(">") });
  }
  flush();
  return found;
}
function lineAssignments(command, words) {
  const out = [];
  for (const word of words) {
    const assign = /^([A-Za-z_]\w*)(?:\[[^\]=]*\])?\+?=/.exec(command.slice(word.start, word.end));
    if (!assign)
      continue;
    const name = assign[1];
    let end = word.end;
    if (word.value === assign[0] && command[end] === "(") {
      for (let depth = 0, quote = null;end < command.length; end++) {
        const ch = command[end];
        if (quote)
          quote = ch === quote ? null : quote;
        else if (ch === "'" || ch === '"')
          quote = ch;
        else if (ch === "(")
          depth++;
        else if (ch === ")" && --depth === 0) {
          end++;
          break;
        }
      }
    }
    out.push({ name, start: word.start, end });
  }
  return out;
}
function offsetsOf(command, text) {
  const out = [];
  for (let i = text ? command.indexOf(text) : -1;i >= 0; i = command.indexOf(text, i + 1))
    out.push(i);
  return out;
}
function lineCommandNodes(command, ast) {
  const out = [];
  const seen = new Set;
  const walk = (node, depth) => {
    if (!node || typeof node !== "object" || seen.has(node) || depth > 200)
      return;
    seen.add(node);
    if (node.type === "Command" && typeof node.pos === "number" && typeof node.end === "number") {
      const words = [node.name, ...node.suffix ?? []].map((w) => typeof w?.value === "string" ? w.value : "");
      const spans = [[node.pos, node.end]];
      const writes = [];
      for (const r of node.redirects ?? []) {
        if ((r?.operator === ">" || r?.operator === ">>" || r?.operator === ">|") && typeof r.target?.value === "string")
          writes.push(r.target.value);
        if (r?.operator !== "<<" && r?.operator !== "<<-" || typeof r.content !== "string" || !r.content)
          continue;
        const at = command.indexOf(r.content, node.end);
        if (at >= 0)
          spans.push([at, at + r.content.length]);
      }
      out.push({ name: words[0], pos: node.pos, end: node.end, spans, words, writes, program: words.some((v) => PROGRAM_NAMES.test(v.split("/").pop() ?? "")) });
    }
    for (const [key, child] of Object.entries(node))
      if (key !== "parent")
        walk(child, depth + 1);
  };
  walk(ast, 0);
  const base = (p) => p.split("/").pop() ?? p;
  const ran = new Set(out.filter((n) => n.program).flatMap((n) => n.words.slice(1).map(base)));
  for (const n of out)
    if (!n.program && n.spans.length > 1 && n.writes.some((w) => ran.has(base(w))))
      n.program = true;
  return out.map(({ words: _words, writes: _writes, ...n }) => n);
}
function programAgents(text) {
  if (!/onecli/.test(text))
    return [];
  return [...text.matchAll(/--agent(['"]?)(\s*,\s*|\s*=\s*|\s+)(['"]?)([^\s,'"\])}]+)\3/g)].map((m) => !m[3] && m[2].includes(",") ? `$${m[4]}` : m[4]);
}
function lineFunctions(command) {
  let commands;
  try {
    parseShell(command);
    commands = extractCommands(command);
  } catch {
    return [];
  }
  const defs = [];
  const seen = new Set;
  const walk = (node, depth) => {
    if (!node || typeof node !== "object" || seen.has(node) || depth > 200)
      return;
    seen.add(node);
    if (node.type === "Function" && typeof node.name?.text === "string" && typeof node.pos === "number" && typeof node.end === "number") {
      defs.push({ name: node.name.text, pos: node.pos, end: node.end });
    }
    for (const [key, child] of Object.entries(node))
      if (key !== "parent")
        walk(child, depth + 1);
  };
  walk(commands[0]?.script?.ast, 0);
  return defs.map((def) => {
    const outside = (offset) => !(def.pos <= offset && offset < def.end);
    const calls = commands.filter((c) => c.name === def.name && (c.pos !== undefined ? outside(c.pos) : offsetsOf(command, c.raw).length > 0 && offsetsOf(command, c.raw).every(outside)));
    const named = command.split(new RegExp(`(?<![\\w.-])${def.name.replace(/[^\w]/g, "\\$&")}(?![\\w.-])`)).length - 1;
    const callSpans = calls.filter((c) => c.pos === undefined).flatMap((c) => offsetsOf(command, c.raw).map((at) => [at, at + c.raw.length]));
    return {
      ...def,
      callSpans,
      calls: calls.map((c) => ({ args: c.args, words: argumentWords(c).map((w) => w.word), at: c.pos ?? offsetsOf(command, c.raw).find(outside) ?? def.pos })),
      methods: (n) => {
        if (named !== calls.length + 1)
          return null;
        const given = calls.map((c) => c.args[n - 1]);
        return given.every((g) => g !== undefined && LITERAL_METHOD.test(g)) ? given : null;
      }
    };
  });
}
function payloadChangedSince(binding) {
  let same = false;
  try {
    if (binding.written && !mayExistAsLink(binding.path))
      return null;
    same = realpathSync4(binding.path) === binding.real && createHash3("sha256").update(readFileSync3(binding.real, "utf-8")).digest("hex") === binding.sha256;
  } catch {
    same = false;
  }
  return same ? null : `Slack post refused: ${binding.path} changed after the card showed it. Ask for approval again with the same command.`;
}
function mayExistAsLink(path) {
  try {
    lstatSync2(path);
    return true;
  } catch (e) {
    return e?.code !== "ENOENT";
  }
}
function canonicalPath(path) {
  try {
    return mayExistAsLink(path) ? realpathSync4(path) : join4(realpathSync4(dirname4(path)), basename2(path));
  } catch {
    return null;
  }
}
var PRINTF_ESCAPES = { "\\": "\\", n: `
`, t: "\t", r: "\r", '"': '"' };
function literalPrintf([format, ...values]) {
  let out = "";
  let next = 0;
  for (let i = 0;i < format.length; i++) {
    const ch = format[i];
    if (ch === "%") {
      const directive = format[++i];
      if (directive === "%")
        out += "%";
      else if (directive === "s" && next < values.length)
        out += values[next++];
      else
        return null;
    } else if (ch === "\\") {
      const escaped = PRINTF_ESCAPES[format[++i]];
      if (escaped === undefined)
        return null;
      out += escaped;
    } else {
      out += ch;
    }
  }
  return next === values.length ? out : null;
}
function literalWrite(cmd) {
  const target = cmd.stdoutReplaced;
  if (target === undefined || /[$`]/.test(target) || cmd.args.some((a) => /[$`]/.test(a)))
    return null;
  if (cmd.name === "cat")
    return !cmd.args.length && cmd.quotedHeredoc !== undefined ? { target, text: cmd.quotedHeredoc } : null;
  if (cmd.name !== "printf" || !cmd.args.length || cmd.args[0].startsWith("-") || cmd.hasInputRedirect)
    return null;
  const text = literalPrintf(cmd.args);
  return text === null ? null : { target, text };
}
function topLevelCommands(ast) {
  const out = new Map;
  for (const [chain, statement] of (ast?.type === "Script" ? ast.commands ?? [] : []).entries()) {
    const node = statement?.type === "Statement" ? statement.command : statement;
    const background = statement?.background === true;
    const links = node?.type === "AndOr" ? node.commands ?? [] : [node];
    const operators = node?.type === "AndOr" ? node.operators ?? [] : [];
    for (const [index, link] of links.entries()) {
      const inner = link?.type === "Statement" ? link.command : link;
      const command = inner?.type === "Pipeline" && inner.commands?.length === 1 ? inner.commands[0] : inner;
      if (command?.type === "Command" && typeof command.pos === "number")
        out.set(command.pos, { chain, index, operators, background });
    }
  }
  return out;
}
function payloadDestination(fields) {
  const { channel, thread_ts: threadTs, ts, reply_broadcast: broadcast } = fields;
  if (typeof channel !== "string")
    return { notShown: "the payload names no channel" };
  if (/[$`]/.test(channel))
    return { notShown: "the payload's channel is a shell variable, which curl sends as written" };
  if (!/^(?:[CDGUW][A-Z0-9]{8,}|#?[a-z0-9][a-z0-9._-]{0,79})$/.test(channel))
    return { notShown: "the payload's channel is not a Slack channel id or name" };
  const stamp = (v) => v === undefined || typeof v === "string" && /^\d+\.\d+$/.test(v);
  if (!stamp(threadTs) || !stamp(ts))
    return { notShown: "the payload's thread_ts or ts is not a message timestamp" };
  return { channel, ...typeof threadTs === "string" ? { threadTs } : {}, ...typeof ts === "string" ? { ts } : {}, ...broadcast === true ? { broadcast: true } : {} };
}
function destinationLine(d) {
  if ("notShown" in d)
    return `Destination not shown: ${d.notShown}.`;
  const kind = /^D/.test(d.channel) ? "the direct message" : /^[UW]/.test(d.channel) ? "a direct message to the user" : /^G/.test(d.channel) ? "the private channel or group message" : "the channel";
  const where = /^[CDGUW][A-Z0-9]{8,}$/.test(d.channel) ? `${kind} ${code(d.channel)}` : `the channel ${code(d.channel.startsWith("#") ? d.channel : `#${d.channel}`)}`;
  return `Destination: ${where}${d.threadTs ? `, in the thread ${code(d.threadTs)}${d.broadcast ? ", also sent to the channel" : ""}` : ""}${d.ts ? `, editing the message ${code(d.ts)}` : ""}.`;
}
function destinationParts(d) {
  if ("notShown" in d)
    return [];
  return [`channel=${d.channel}`, ...d.threadTs ? [`thread_ts=${d.threadTs}`] : [], ...d.ts ? [`ts=${d.ts}`] : [], ...d.broadcast ? ["reply_broadcast=true"] : []];
}
function payloadMessage(raw) {
  let body;
  try {
    body = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!body || typeof body !== "object" || Array.isArray(body))
    return null;
  const fields = body;
  if (fields.attachments !== undefined)
    return null;
  if (fields.blocks !== undefined) {
    const text = blocksText(fields.blocks);
    if (text === null)
      return null;
    const notification = typeof fields.text === "string" && fields.text !== blocksText(fields.blocks, false) ? fields.text : undefined;
    const exact = typeof fields.channel === "string" && Object.keys(fields).every((k) => k === "blocks" || EXACT_SLACK_FIELDS.has(k));
    return { text, exact, simplified: true, destination: payloadDestination(fields), ...notification !== undefined ? { notification } : {} };
  }
  if (typeof fields.text !== "string")
    return null;
  return { text: fields.text, destination: payloadDestination(fields), exact: typeof fields.channel === "string" && Object.keys(fields).every((k) => EXACT_SLACK_FIELDS.has(k)) };
}
function blocksText(blocks, codeTicks = true) {
  if (!Array.isArray(blocks))
    return null;
  const inline = (elements) => {
    if (!Array.isArray(elements))
      return null;
    let out = "";
    for (const el of elements) {
      const s = (k) => typeof el?.[k] === "string" ? el[k] : null;
      const style = el?.style;
      const piece = el?.type === "text" ? codeTicks && style?.code === true && s("text") !== null ? `\`${s("text")}\`` : s("text") : el?.type === "link" ? s("url") === null ? null : s("text") === null ? s("url") : `${s("text")} (${s("url")})` : el?.type === "user" ? s("user_id") && `<@${s("user_id")}>` : el?.type === "channel" ? s("channel_id") && `<#${s("channel_id")}>` : el?.type === "usergroup" ? s("usergroup_id") && `<!subteam^${s("usergroup_id")}>` : el?.type === "broadcast" ? s("range") && `<!${s("range")}>` : el?.type === "emoji" ? s("name") && `:${s("name")}:` : null;
      if (piece === null)
        return null;
      out += piece;
    }
    return out;
  };
  const lines = [];
  for (const block of blocks) {
    const text = block?.text?.text;
    if ((block?.type === "section" || block?.type === "header") && typeof text === "string" && block.fields === undefined && block.accessory === undefined) {
      lines.push(text);
      continue;
    }
    if (block?.type !== "rich_text" || !Array.isArray(block.elements))
      return null;
    for (const part of block.elements) {
      if (part?.type === "rich_text_list" && Array.isArray(part.elements)) {
        const indent = "  ".repeat(typeof part.indent === "number" ? part.indent : 0);
        for (const [n, item] of part.elements.entries()) {
          const line = inline(item?.elements);
          if (line === null)
            return null;
          const start = typeof part.offset === "number" ? part.offset : 0;
          lines.push(`${indent}${part.style === "ordered" ? `${start + n + 1}.` : "\u2022"} ${line}`);
        }
        continue;
      }
      if (part?.type !== "rich_text_section" && part?.type !== "rich_text_preformatted" && part?.type !== "rich_text_quote")
        return null;
      const line = inline(part.elements);
      if (line === null)
        return null;
      lines.push(part.type === "rich_text_quote" ? line.split(`
`).map((l) => `> ${l}`).join(`
`) : line);
    }
  }
  return lines.join(`
`);
}
var CLIENT_SETUP_NAMES = /\b(?:PATH|HOME|CURL_HOME|XDG_CONFIG_HOME)=|curlrc/;
var SYSTEM_BIN = /^\/(?:usr\/)?bin\/[^/]+$/;
function curlSetupUnproven(cmd, line) {
  const path = cmd.raw.split(/\s+/).map((w) => w.replace(/^['"]|['"]$/g, "")).find((w) => w.includes("/") && commandName(w) === cmd.name);
  if (path !== undefined && !SYSTEM_BIN.test(path))
    return `${code(clip(path, 60))} may be any program`;
  if (CLIENT_SETUP_NAMES.test(line))
    return "the line changes where curl is found or which config file it reads";
  if (cmd.args[0] === "-q" || cmd.args[0] === "--disable")
    return null;
  const home = process.env.HOME ?? homedir3();
  const found = [
    ...process.env.CURL_HOME ? [join4(process.env.CURL_HOME, ".curlrc")] : [],
    join4(process.env.XDG_CONFIG_HOME ?? join4(home, ".config"), "curlrc"),
    join4(home, ".curlrc")
  ].find(mayExist);
  return found ? `curl also reads ${code(found)}, which can add requests` : null;
}
function cdsRanBefore(cmd) {
  const script = cmd.script;
  if (!script || cmd.pos === undefined)
    return false;
  const before = script.cds.filter((step) => step.pos < cmd.pos);
  if (!before.length)
    return true;
  const own = script.links.get(cmd.pos);
  return before.every((step) => {
    const link = script.links.get(step.pos);
    return own !== undefined && link !== undefined && step.scopeEnd === undefined && link.chain === own.chain && own.operators.slice(link.index, own.index).every((op) => op === "&&");
  });
}
function writtenPayload(writes, post, canonical) {
  if (!writes.length)
    return null;
  const top = topLevelCommands(post.script?.ast);
  const own = post.pos === undefined ? undefined : top.get(post.pos);
  let text;
  for (const writer of writes) {
    const write = literalWrite(writer);
    const place = writer.pos === undefined ? undefined : top.get(writer.pos);
    const dirs = commandDirs(writer);
    const target = write && (write.target.startsWith("/") ? write.target : dirs.length === 1 && dirs[0] ? join4(dirs[0], write.target) : null);
    if (!write || !target || write.target.split("/").includes("..") || canonicalPath(target) !== canonical) {
      return { notShown: "another command runs before the post and may change what it sends; post it in a command of its own" };
    }
    const runs = own !== undefined && place !== undefined && !place.background && (place.chain === own.chain ? own.operators.slice(0, own.index).every((op) => op === "&&") : place.chain < own.chain && place.operators.length === 0);
    if (!runs)
      return { notShown: "the line writes the payload in a step that may not run, or runs beside the post" };
    text = write.text;
  }
  return { text };
}
function statementPlaces(command, commands) {
  const ast = commands[0]?.script?.ast;
  const statements = (ast?.type === "Script" ? ast.commands ?? [] : []).filter((st) => typeof st?.pos === "number" && typeof st?.end === "number");
  const startOf = (offset) => statements.find((st) => st.pos <= offset && offset < st.end)?.pos;
  const out = new Map;
  for (const c of commands) {
    const starts = (c.pos !== undefined ? [c.pos] : offsetsOf(command, c.raw)).map(startOf);
    out.set(c, starts.every((p) => p !== undefined) ? [...new Set(starts)] : []);
  }
  return out;
}
function postMessage(command, method, opts) {
  const notShown = (reason) => ({ notShown: reason });
  if (!EXACT_SLACK_METHODS.has(method))
    return notShown(`the guard shows text only for ${[...EXACT_SLACK_METHODS].join(" and ")}`);
  let commands;
  try {
    parseShell(command);
    commands = extractCommands(command);
  } catch {
    return notShown("the guard can't read the line as bash will");
  }
  const strip = (t) => t.replace(/['"\\]/g, "");
  const called = (c) => strip(HTTP_CLIENTS.has(c.name) ? clientUrlSlots(c.name, c.args).map((k) => c.args[k]).join(" ") : c.raw);
  const methodsNamed = (c) => [...called(c).matchAll(SLACK_API_BASE)].map((m) => SLACK_METHOD_AFTER.exec(called(c).slice(m.index + m[0].length))?.[1]);
  const naming = commands.filter((c) => methodsNamed(c).length > 0);
  const [cmd] = naming;
  if (!cmd || cmd.name !== "curl")
    return notShown("the guard reads text only from a curl call");
  const own = methodsNamed(cmd);
  if (own.length !== 1 || own[0] !== method)
    return notShown("a Slack call runs before the post, or beside it in the same curl");
  if (naming.slice(1).some((c) => methodsNamed(c).some((m) => m === undefined || !SLACK_READ_METHOD.test(m)))) {
    return notShown("the line makes more than one Slack call");
  }
  const places = statementPlaces(command, commands);
  const postPlaces = places.get(cmd) ?? [];
  if (postPlaces.length !== 1)
    return notShown("the guard can't place the post on the line");
  const [at] = postPlaces;
  const ahead = commands.filter((c) => c !== cmd && c.name !== "cd" && (!places.get(c)?.length || places.get(c).some((p) => p < at || p === at && (c.pos === undefined || cmd.pos === undefined || c.pos < cmd.pos))));
  if (ahead.some((c) => literalWrite(c) === null)) {
    return notShown("another command runs before the post and may change what it sends; post it in a command of its own");
  }
  if (commands[0]?.script && opts.cwd !== undefined)
    commands[0].script.cwd = opts.cwd;
  const onlyThePost = commands.length === 1;
  if (cmd.args.some((a) => a === "--next" || a === "-:"))
    return notShown("the call makes more than one request");
  if (cmd.args.some((a) => /[$`]/.test(a)))
    return notShown("a word on the call is only known when it runs");
  const setup = curlSetupUnproven(cmd, command);
  if (setup)
    return notShown(setup);
  const parsed = exactCurlOptions(cmd.args);
  if (!parsed)
    return notShown("the call uses a curl option the guard does not read");
  const alone = onlyThePost && !parsed.options.some((o) => o.flag === "--output");
  if (parsed.urls.length !== 1 || !/^https:\/\/(?:[a-z0-9-]+\.)?slack\.com\/api\/[A-Za-z.]+$/.test(parsed.urls[0]))
    return notShown("the call does not name one plain Slack API URL");
  if (parsed.options.some((o) => o.flag === "--request" && o.value !== "POST" || o.flag === "--header" && /^\s*host\s*:/i.test(o.value ?? ""))) {
    return notShown("the call changes its request method or host");
  }
  const bodies = parsed.options.filter((o) => BODY_FLAGS.has(o.flag));
  if (bodies.length !== 1)
    return notShown("the call sends no body, or more than one");
  const [body] = bodies;
  if (!body.value.startsWith("@") || body.flag === "--data-raw") {
    if (ahead.length)
      return notShown("another command runs before the post and may change what it sends; post it in a command of its own");
    const written = [...cmd.raw.matchAll(/'([^']*)'/g)].map((m) => m[1]);
    const message = written.includes(body.value) ? payloadMessage(body.value) : null;
    return message ? { ...message, body: body.value, alone } : notShown("the body is not one single-quoted Slack message the guard can read");
  }
  const named = body.value.slice(1);
  if (named === "-" || !named)
    return notShown("the body is read from stdin");
  if (named.split("/").includes(".."))
    return notShown(`the payload path ${code(named)} climbs with ${code("..")}, which curl resolves through links the guard doesn't follow`);
  const base = named.split("/").pop();
  if (command.split(base).length - 1 > 1 + ahead.length)
    return notShown(`the line also names ${code(base)}, so it may write it first; post it in a command of its own`);
  if (!named.startsWith("/") && !cdsRanBefore(cmd))
    return notShown("which directory the file is read from depends on a cd that may not run");
  const dirs = commandDirs(cmd);
  const dir = dirs.length === 1 ? dirs[0] : undefined;
  const path = named.startsWith("/") ? named : dir ? join4(dir, named) : null;
  if (path === null)
    return notShown("the guard can't tell which directory the file is read from");
  if (!opts.nanoclaw)
    return notShown("outside NanoClaw the file is not checked again after approval");
  const canonical = canonicalPath(path);
  if (canonical === null)
    return notShown(`the directory ${code(named)} is read from doesn't exist`);
  const written = writtenPayload(ahead, cmd, canonical);
  if (written && "notShown" in written)
    return written;
  if (written) {
    if (mayExistAsLink(path) && readBodyFile(path, dir, PAYLOAD_EXTENSIONS) !== written.text) {
      return notShown(`${code(named)} already holds other text, which the post would send if the write failed; write the message to a new file`);
    }
    const message = payloadMessage(written.text);
    if (message === null)
      return notShown(`the text the line writes to ${code(named)} has blocks or attachments the guard can't show, or isn't JSON`);
    return { ...message, alone, body: written.text, from: named, written: true, payload: { path, real: canonical, sha256: createHash3("sha256").update(written.text).digest("hex"), written: true } };
  }
  const raw = readBodyFile(path, dir, PAYLOAD_EXTENSIONS);
  if (raw === null)
    return notShown(`${code(named)} is missing, not a .json or .txt file, or outside the working directories`);
  const message = payloadMessage(raw);
  if (message === null)
    return notShown(`${code(named)} holds blocks or attachments the guard can't show as text`);
  return { ...message, alone, body: raw, from: named, payload: { path, real: realpathSync4(path), sha256: createHash3("sha256").update(raw).digest("hex") } };
}
function postsAsAnotherPerson(agent, nanoclaw, workgroupId) {
  const scope = currentSendScope();
  if (scope === null || scope === "unreadable")
    return false;
  const person = scope.slack.people[agent];
  const approver = nanoclaw ? workgroupId === undefined ? undefined : scope.slack.workgroupPeople[workgroupId] : scope.slack.operator;
  if (nanoclaw && approver === undefined)
    return false;
  return person !== undefined && person !== approver;
}
function soleCommand(command) {
  try {
    const commands = extractCommands(command);
    return commands.length === 1 && commands[0].raw.trim() === command.trim();
  } catch {
    return false;
  }
}
function evaluateSlackPost(command, workgroupId = process.env.NANOCLAW_WORKGROUP_ID, opts = {}) {
  const posts = command ? gatedSlackPosts(command, workgroupId) : [];
  if (!posts.length)
    return { action: "allow" };
  const nanoclaw = opts.nanoclaw ?? IS_NANOCLAW;
  const [first] = posts;
  const method = posts.find((p) => p.method !== "unknown")?.method;
  const label = method ? `Slack post in your name (${method})` : "Slack call in your name";
  if (carriesCredential(command, opts.cwd ?? currentWorkingDir()))
    return { action: "gate", label, deny: LITERAL_CREDENTIAL_REASON };
  const agents = [...new Set(posts.map((p) => p.onecliAgent).filter((a) => a !== null))];
  const who = (agent) => agent.startsWith("$") ? `the OneCLI identity in ${code(agent)}, which the line doesn't fix` : `the OneCLI identity ${code(agent)}`;
  const other = posts.find((p) => p.onecliAgent !== null && p.literal && postsAsAnotherPerson(p.onecliAgent, nanoclaw, workgroupId))?.onecliAgent;
  if (other) {
    const approver = nanoclaw ? "this group's sender" : "this terminal's operator";
    return {
      action: "gate",
      label,
      deny: `Slack post refused: it posts as ${who(other)}, which the send scope maps to someone other than ${approver}, who would approve it. Post it from a session of that person's group.`
    };
  }
  const token = posts.some((p) => p.userToken) ? ", with a Slack user token the line sends" : "";
  const as = (agents.length ? ` as you, through ${agents.map(who).join(" and ")}` : " as you") + token;
  const line = command.replace(RESPONSE_READER, "");
  const message = posts.length > 1 ? { notShown: "the line makes more than one Slack call" } : method ? postMessage(line, method, { cwd: opts.cwd, nanoclaw }) : { notShown: "the shell fills in the method" };
  if (!("notShown" in message) && [message.text, message.notification, message.body].some((t) => t !== undefined && proseHoldsCredential(t))) {
    return { action: "gate", label, deny: LITERAL_CREDENTIAL_REASON };
  }
  if (posts.some((p) => p.method === "unknown") && !namesSlackWebhook(command)) {
    return {
      action: "gate",
      label,
      deny: "Refused: the guard can't read whether this calls the Slack API, or which method. If it does, write the method in the URL, as in https://slack.com/api/conversations.history, and its parameters in the line, one call per command; if not, write its URL out. Either way: no -K/--config file, curl flags written out, variables only inside quoted data, search text with -G --data-urlencode. Never write a secret or a proxy password into the line: the gateway adds the Authorization header. If the URL is a webhook or anything else secret, or the line already does all this, stop and ask."
    };
  }
  const unshown = "notShown" in message ? message.notShown : !message.exact ? `the message names no channel, or carries a field the card does not show (it shows ${[...EXACT_SLACK_FIELDS].join(", ")} and blocks)` : ("notShown" in message.destination) ? `the destination is not shown: ${message.destination.notShown}` : [message.text, message.notification ?? ""].some((t) => t.includes("\u2039")) && [message.text, message.notification ?? ""].some((t) => defuse(t) !== t) ? "the message holds a \u2039 beside a mention or link, which the card shows as \u2039 too" : !plainSimpleCommand(line) ? "the line is more than one plainly written curl call (a second command, a loop, a redirect, a variable or a joined quote)" : !message.alone ? "the line does more than the post: no cd and no --output" : null;
  let summary;
  let whole = null;
  let inFile = false;
  let factsPayload;
  if ("notShown" in message && nanoclaw) {
    const facts = slackCallFacts(line, method, opts.cwd);
    factsPayload = facts.payload;
    const posting = method !== undefined && /^chat\.(?:postMessage|update|postEphemeral|scheduleMessage)$/.test(method);
    summary = [
      `The agent wants to ${posting ? "post to" : "call"} Slack${as} (${first.why}). \u26A0\uFE0F Message text not shown: ${message.notShown}.`,
      "",
      "What the command states, which this card cannot confirm is what Slack receives:",
      ...facts.lines
    ].join(`
`);
  } else if ("notShown" in message) {
    summary = `The agent wants to post to Slack${as} (${first.why}). Message text not shown: ${message.notShown}. Destination not shown, for the same reason. Check the full command before approving.`;
  } else {
    const angled = [message.text, message.notification ?? ""].some((t) => defuse(t) !== t);
    const cut = message.text.length > SLACK_TEXT_MAX_CHARS || (message.notification?.length ?? 0) > SLACK_NOTIFICATION_MAX_CHARS;
    inFile = nanoclaw && unshown === null && [message.text, message.notification ?? ""].some((t) => BREAKS_CODE_BLOCK.test(t));
    const lines = (shown, cutNote, notification = (message.notification ?? "").slice(0, SLACK_NOTIFICATION_MAX_CHARS)) => inFile ? [
      `The agent wants to post to Slack${as}${message.from ? message.written ? ` (the line writes it to ${code(message.from)} before posting)` : ` (read from ${code(message.from)}; the post goes ahead only if the file still holds this)` : ""}:`,
      "",
      destinationLine(message.destination),
      "",
      `${message.simplified ? "Message text (formatting simplified)" : "Message text"}${message.notification !== undefined ? " and notification text" : ""}: in the file beside this card, exactly as ${message.notification !== undefined ? "they" : "it"} will post. The text holds three backticks or tildes in a row, or an {{emoji:\u2026}} placeholder, which would end this card's code block early.`
    ].join(`
`) : [
      `The agent wants to post this to Slack${as}${message.from ? message.written ? ` (the line writes it to ${code(message.from)} before posting)` : ` (read from ${code(message.from)}; the post goes ahead only if the file still holds this)` : ""}:`,
      "",
      destinationLine(message.destination),
      "",
      ...message.simplified ? ["Message text (formatting simplified):"] : [],
      messageBlock(shown),
      ...cutNote,
      ...message.notification !== undefined ? ["", "Notification text (shown in alerts and search):", messageBlock(notification)] : [],
      ...message.notification !== undefined && notification.length < message.notification.length ? [`Notification text cut: the first ${notification.length} of ${message.notification.length} characters are shown.`] : [],
      ...angled ? ["", ANGLE_NOTE] : []
    ].join(`
`);
    const textCut = message.text.length > SLACK_TEXT_MAX_CHARS;
    summary = cut ? lines(textCut ? message.text.slice(0, SLACK_TEXT_MAX_CHARS) : message.text, textCut ? ["", `Text truncated: the first ${SLACK_TEXT_MAX_CHARS} of ${message.text.length} characters are shown.`] : []) : lines(message.text, []);
    if (cut) {
      whole = {
        summary: lines(message.text, [], message.notification),
        text: [
          destinationLine(message.destination),
          "",
          message.text,
          ...message.notification !== undefined ? ["", "Notification text (shown in alerts and search):", message.notification] : []
        ].join(`
`)
      };
    }
  }
  const postFields = nanoclaw && !("notShown" in message) ? {
    text: message.text,
    ...!("notShown" in message.destination) ? { channel: message.destination.channel } : {},
    ...message.notification !== undefined ? { notification: message.notification } : {}
  } : undefined;
  if (nanoclaw && unshown !== null) {
    const shownText = !("notShown" in message) && message.exact && soleCommand(command);
    const caveat = `\u26A0\uFE0F This card may not show everything the call does: ${unshown}.

`;
    return {
      action: "gate",
      label,
      summary: "notShown" in message ? summary : `${caveat}${summary}`,
      ...shownText ? { sendParts: [message.text, ...destinationParts(message.destination)] } : {},
      ...shownText && message.simplified ? { textFlattened: true } : {},
      ...whole ? { fullSummary: `${caveat}${whole.summary}`, wholeEmail: whole.text } : {},
      ...!("notShown" in message) && message.payload ? { payload: message.payload } : factsPayload ? { payload: factsPayload } : {},
      ...postFields ? { postFields } : {}
    };
  }
  const exact = unshown === null;
  if (exact && inFile) {
    const m = message;
    return {
      action: "gate",
      label,
      summary,
      sendParts: [m.text, ...destinationParts(m.destination)],
      ...message.simplified ? { textFlattened: true } : {},
      textInFile: true,
      ...postFields ? { postFields } : {},
      wholeEmail: [
        destinationLine(m.destination),
        "",
        m.text,
        ...m.notification !== undefined ? ["", "Notification text (shown in alerts and search):", m.notification] : []
      ].join(`
`),
      ...m.payload ? { payload: m.payload } : {}
    };
  }
  return {
    action: "gate",
    label,
    summary,
    ...exact ? { sendParts: [message.text, ...destinationParts(message.destination)] } : {},
    ...exact && message.simplified ? { textFlattened: true } : {},
    ...exact && nanoclaw ? whole ? { fullSummary: whole.summary, wholeEmail: whole.text } : { pureSend: true } : {},
    ...postFields ? { postFields } : {},
    ...!("notShown" in message) && message.payload ? { payload: message.payload } : {}
  };
}
function slackCallFields(command, method, cwd) {
  const fields = new Map;
  const out = { fields };
  let commands;
  try {
    commands = extractCommands(command);
  } catch {
    return out;
  }
  if (commands[0]?.script && cwd !== undefined)
    commands[0].script.cwd = cwd;
  const named = commands.filter((c) => c.name === "curl" && method !== undefined && c.args.some((a) => a.includes(`slack.com/api/${method}`)));
  if (named.length !== 1)
    return out;
  const [cmd] = named;
  const parsed = parseOptions(cmd.args, CURL_OPTIONS);
  const put = (k, v) => {
    if (fields.has(k))
      return;
    if (typeof v === "string" || typeof v === "number")
      fields.set(k, String(v));
    else if (Array.isArray(v))
      fields.set(k, v.map((x) => x && typeof x === "object" ? x.title ?? x.id : x).filter((x) => typeof x === "string").join(", "));
  };
  const putForm = (text) => {
    for (const pair of text.split("&")) {
      const eq = pair.indexOf("=");
      if (eq <= 0)
        continue;
      try {
        put(decodeURIComponent(pair.slice(0, eq).replace(/\+/g, " ")), decodeURIComponent(pair.slice(eq + 1).replace(/\+/g, " ")));
      } catch {
        put(pair.slice(0, eq), pair.slice(eq + 1));
      }
    }
  };
  const putBody = (text) => {
    const trimmed = text.trim();
    if (trimmed.startsWith("{")) {
      try {
        const json = JSON.parse(trimmed);
        if (json && typeof json === "object" && !Array.isArray(json))
          for (const [k, v] of Object.entries(json))
            put(k, v);
      } catch {}
    } else {
      putForm(trimmed);
    }
  };
  const dirs = commandDirs(cmd);
  for (const [name, value] of parsed.options) {
    if (value === undefined)
      continue;
    if (name === "form" || name === "form-string") {
      const eq = value.indexOf("=");
      if (eq > 0 && name === "form" && value[eq + 1] === "@") {
        const [path, ...params] = value.slice(eq + 2).split(";");
        const sentAs = params.map((p) => /^\s*filename="?([^"]*)"?\s*$/.exec(p)?.[1]).find((n) => n !== undefined);
        put(value.slice(0, eq), sentAs !== undefined ? `${sentAs} (read from ${path})` : path);
      } else if (eq > 0) {
        put(value.slice(0, eq), value.slice(eq + 1));
      }
    } else if (["data", "data-raw", "data-binary", "data-ascii", "data-urlencode", "json"].includes(name)) {
      if (value.startsWith("@") && name !== "data-raw") {
        const file = value.slice(1);
        const path = file.startsWith("/") ? file : dirs.length === 1 && dirs[0] ? join4(dirs[0], file) : null;
        const base = file.split("/").pop() ?? file;
        const raw = path === null || file.split("/").includes("..") || out.from !== undefined || commands.length > 1 || command.split(base).length - 1 > 1 ? null : readBodyFile(path, cwd, PAYLOAD_EXTENSIONS);
        if (raw === null) {
          out.readWhenSent ??= file;
        } else {
          putBody(raw);
          out.from = file;
          out.payload = { path, real: realpathSync4(path), sha256: createHash3("sha256").update(raw).digest("hex") };
        }
      } else if (name === "data-urlencode") {
        const eq = value.indexOf("=");
        if (eq > 0)
          put(value.slice(0, eq), value.slice(eq + 1));
      } else {
        putBody(value);
      }
    }
  }
  for (const url of [...parsed.operands, ...parsed.options.filter(([n]) => n === "url").map(([, v]) => v ?? "")]) {
    const q = url.indexOf("?");
    if (/slack\.com\/api\//.test(url) && q >= 0)
      putForm(url.slice(q + 1));
  }
  return out;
}
var SLACK_WEBHOOK_URL = /hooks\.slack\.com\/(?:services|workflows|triggers)\//i;
var SLACK_WEBHOOK_NAMED = /hooks\.slack\.com|(?:slack|web)[-_]?hook|hook[-_]?url|\$\{?\w*hook/i;
var namesSlackWebhook = (command) => SLACK_WEBHOOK_NAMED.test(command.replace(/\\\n|["'\\]/g, ""));
var SLACK_CALL_FIELDS = [
  [/^reactions\./, [["Emoji", ["name"]], ["On the message", ["timestamp", "ts"]]]],
  [/^chat\.delete/, [["Message", ["ts"]]]],
  [/^files\./, [["File", ["file", "filename"]], ["Title", ["title", "files"]], ["Comment", ["initial_comment"]], ["Thread", ["thread_ts"]]]],
  [/^chat\./, [["Text", ["text"]], ["Thread", ["thread_ts"]], ["Message", ["ts"]]]]
];
function slackCallFacts(command, method, cwd) {
  const { fields, payload, from, readWhenSent } = slackCallFields(command, method, cwd);
  const shown = (v) => /[$`]/.test(v) ? "set when the command runs" : proseHoldsCredential(v) || SLACK_WEBHOOK_URL.test(v) ? "not shown: it looks like a credential" : code(inline(clip(v, 300)));
  const webhook = !method && namesSlackWebhook(command);
  const lines = [`Method: ${method ? code(method) : webhook ? "a Slack webhook (its URL is a credential, so it is not shown)" : "not readable from the command"}`];
  const channel = ["channel", "channel_id", "channels"].map((k) => fields.get(k)).find((v) => v !== undefined);
  lines.push(`Channel: ${channel !== undefined ? shown(channel) : webhook ? "the one the webhook posts to, which the command does not name" : "not stated in the command"}`);
  const kind = method ? SLACK_CALL_FIELDS.find(([re]) => re.test(method))?.[1] ?? [] : [];
  for (const [title, keys] of kind) {
    const value = keys.map((k) => fields.get(k)).find((v) => v !== undefined);
    if (value !== undefined)
      lines.push(`${title}: ${shown(value)}`);
  }
  if (from !== undefined)
    lines.push(`Read from ${code(from)}; the call goes ahead only if the file still holds this.`);
  if (readWhenSent !== undefined)
    lines.push(`More of the call is read from ${code(readWhenSent)} when it is sent, which this card does not show.`);
  return { lines, ...payload ? { payload } : {} };
}
var JQ_OUTPUT_OPTION = String.raw`(?:-[rcejMSaC]+|--(?:raw-output|compact-output|exit-status|join-output|monochrome-output|color-output|sort-keys|ascii-output))`;
var RESPONSE_READER = new RegExp(String.raw`\s*(?:2>&1\s*)?\|\s*(?:(?:head|tail)(?:\s+(?:-n\s*\d+|-\d+))?|jq(?:\s+${JQ_OUTPUT_OPTION})*(?:\s+(?:'[^']*'|"[^"$\`\\!]*"|\.[\w.]*))?(?:\s+${JQ_OUTPUT_OPTION})*)\s*$`);
var SLACK_NOTIFICATION_MAX_CHARS = 300;
var ANGLE_NOTE = "Each \u2039 above is a < in the post (a mention or link), shown so this card pings and links no one.";
function plainSimpleCommand(line) {
  const s = line.trim();
  let i = 0;
  while (i < s.length) {
    if (s[i] === " " || s[i] === "\t") {
      i++;
      continue;
    }
    if (s[i] === "'" || s[i] === '"') {
      const close = s.indexOf(s[i], i + 1);
      if (close < 0 || s[i] === '"' && /[$`\\!]/.test(s.slice(i + 1, close)))
        return false;
      i = close + 1;
    } else {
      const run = /^[\w@%+=:,./-]+/.exec(s.slice(i));
      if (!run)
        return false;
      i += run[0].length;
    }
    if (i < s.length && s[i] !== " " && s[i] !== "\t")
      return false;
  }
  return s.length > 0;
}
var EXACT_SLACK_METHODS = new Set(["chat.postMessage", "chat.update"]);
var EXACT_SLACK_FIELDS = new Set(["channel", "text", "thread_ts", "ts", "reply_broadcast", "unfurl_links", "unfurl_media", "mrkdwn"]);
var BODY_FLAGS = new Set(["--data", "--data-raw", "--data-binary", "--data-ascii", "--json"]);
var EXACT_CURL_OPTIONS = new Set([
  "silent",
  "show-error",
  "fail",
  "fail-with-body",
  "disable",
  "location",
  "compressed",
  "verbose",
  "include",
  "show-headers",
  "no-progress-meter",
  "header",
  "request",
  "data",
  "data-raw",
  "data-binary",
  "data-ascii",
  "json",
  "output",
  "max-time",
  "connect-timeout",
  "retry",
  "write-out",
  "url"
]);
function exactCurlOptions(args) {
  const parsed = parseOptions(args, CURL_OPTIONS);
  if (parsed.unknown.length || parsed.optionNames.some((n) => n.startsWith("--expand-")))
    return null;
  if (parsed.options.some(([name, value]) => !EXACT_CURL_OPTIONS.has(name) || CURL_OPTIONS.long[name] === true && value === undefined))
    return null;
  return {
    options: parsed.options.filter(([name]) => name !== "url").map(([name, value]) => ({ flag: `--${name}`, value })),
    urls: [...parsed.operands, ...parsed.options.filter(([name]) => name === "url").map(([, value]) => value)]
  };
}
var ONECLI_FREE = {
  agents: new Set(["delete", "rename", "secrets", "set-secrets", "set-secret-mode"]),
  secrets: new Set(["list", "create", "update", "delete"]),
  apps: new Set(["list", "get", "configure", "remove", "disconnect"]),
  rules: new Set(["list", "create", "update", "delete"]),
  auth: new Set(["login", "logout", "status"]),
  config: new Set(["get", "set"])
};
var ONECLI_FREE_ALONE = new Set(["help", "version", "migrate"]);
var ONECLI_FILTERED = new Set(["list", "get-default"]);
var ONECLI_SAFE_FIELDS = new Set(["id", "identifier", "name", "isDefault", "createdAt", "secretMode"]);
var ONECLI_FIELD_OPTIONS = ["--fields", "--quiet"];
var ONECLI_SAFE_LISTING = "onecli agents list --fields id,identifier,name";
var ONECLI_RUN_RE = /(?:^|[\s/])onecli\s+run\s/;
var ONECLI_DRY_RUNS = new Set(["create", "regenerate-token", "regenerate-api-key"]);
var PROC_PATH_RE = /^\/proc(?:\/|$)/;
var DEV_PROC_LINK_RE = /^\/dev\/(?:fd|stdin|stdout|stderr)(?:\/|$)[^]*\.\./;
function readsProc(word) {
  const path = word.slice(word.startsWith("/") ? 0 : word.indexOf("=") + 1);
  if (!path.startsWith("/"))
    return false;
  return PROC_PATH_RE.test(pathNormalize(path)) || DEV_PROC_LINK_RE.test(path.replace(/\/+/g, "/"));
}
function onecliDryRun(words) {
  let on = false;
  for (const w of words) {
    if (w === "--dry-run")
      on = true;
    else if (w.startsWith("--dry-run="))
      on = /^(?:true|1)$/i.test(w.slice("--dry-run=".length));
  }
  return on;
}
var ONECLI_ENV_VIEWERS = new Set(["env", "printenv"]);
var ONECLI_SCRIPT_DEPTH_MAX = 4;
function onecliSafeFields(args) {
  const values = [];
  for (let i = 0;i < args.length; i++) {
    for (const option of ONECLI_FIELD_OPTIONS) {
      if (args[i] === option)
        values.push(args[++i] ?? "");
      else if (args[i].startsWith(`${option}=`))
        values.push(args[i].slice(option.length + 1));
    }
  }
  return values.length > 0 && values.every((v) => {
    const fields = v.split(",").map((f) => f.trim()).filter(Boolean);
    return fields.length > 0 && fields.every((f) => ONECLI_SAFE_FIELDS.has(f));
  });
}
function onecliRunChildReason(cmd) {
  const prints = ONECLI_ENV_VIEWERS.has(cmd.name) || [...cmd.args, ...cmd.stdinFiles ?? []].some(readsProc);
  if (!prints)
    return null;
  return `Refused: \`onecli run\` puts the agent's OneCLI access token in the child's proxy variables, and \`${cmd.name}\` ` + `would print them (/proc holds every process's environment). Run \`onecli run --agent <id> --dry-run -- true\` to see which variables it injects, without their values.`;
}
function onecliTokenReason(cmd) {
  if (cmd.name !== "onecli")
    return ONECLI_RUN_RE.test(cmd.raw) ? onecliRunChildReason(cmd) : null;
  if (cmd.args.includes("--help") || cmd.args.includes("-h"))
    return null;
  const words = cmd.args.filter((a) => !a.startsWith("-"));
  const [group, sub] = words;
  if (group === undefined || group === "run" || ONECLI_FREE_ALONE.has(group))
    return null;
  if (sub !== undefined && ONECLI_FREE[group]?.has(sub))
    return null;
  if (group === "agents" && sub !== undefined && ONECLI_FILTERED.has(sub) && onecliSafeFields(cmd.args))
    return null;
  if (sub !== undefined && ONECLI_DRY_RUNS.has(sub) && onecliDryRun(cmd.args))
    return null;
  if (cmd.stdoutLast === "/dev/null")
    return null;
  const what = `onecli ${[group, sub].filter(Boolean).join(" ")}`;
  const fix = group === "agents" && sub === "get-default" ? "onecli agents get-default --fields id,identifier,name" : group === "agents" && sub === "create" ? `onecli agents create --name <name> --identifier <id> > /dev/null && ${ONECLI_SAFE_LISTING}` : group === "agents" && sub === "regenerate-token" ? "onecli agents regenerate-token --id <id> > /dev/null" : group === "auth" ? "onecli auth status" : group === "agents" && sub !== undefined && ONECLI_FILTERED.has(sub) ? ONECLI_SAFE_LISTING : `${what} > /dev/null && ${ONECLI_SAFE_LISTING}`;
  return `Refused: \`${what}\` can print a OneCLI access token or API key into this session. Run \`${fix}\` instead` + ` (the only agent fields shown are ${[...ONECLI_SAFE_FIELDS].join(", ")}).`;
}
function onecliTokenInScripts(commands, line, depth = 0, underRun = false) {
  if (!underRun && !/onecli/.test(line.replace(/['"\\]/g, "")))
    return null;
  for (const cmd of commands) {
    const runs = underRun || cmd.name !== "onecli" && ONECLI_RUN_RE.test(cmd.raw);
    const check = (step) => onecliTokenReason(step) ?? (runs ? onecliRunChildReason(step) : null);
    const scripts = scriptsRun(cmd);
    if (scripts === null || scripts.length && depth >= ONECLI_SCRIPT_DEPTH_MAX) {
      if (/\bonecli\b/.test(line)) {
        return `Refused: this line has a shell run a script the guard can't read, and it names onecli. Run the onecli command directly, e.g. \`${ONECLI_SAFE_LISTING}\`.`;
      }
      continue;
    }
    for (const { text, steps } of scripts) {
      const inner = steps ?? extractCommands(text);
      for (const step of inner) {
        const reason = check(step) ?? execRuns(step).map((r) => r.inner ? check(r.inner) : null).find(Boolean) ?? null;
        if (reason)
          return reason;
      }
      const nested = onecliTokenInScripts(inner, text, depth + 1, runs);
      if (nested)
        return nested;
    }
  }
  return null;
}

// plugins/workflow-agents/hooks/guard-policy.ts
var SHELL_TOOLS = new Set(["exec_command", "local_shell_call", "shell", "Bash"]);
var TEAM_AUTO_SENTINEL = ".team-auto-active";
var TEAM_AUTO_SENTINEL_MAX_AGE_MS = 2 * 60 * 60 * 1000;
function isUserInputTool(toolName) {
  if (typeof toolName !== "string")
    return false;
  const normalized = toolName.toLowerCase().replace(/[^a-z0-9]+/g, "_");
  return normalized === "request_user_input" || normalized.endsWith("_request_user_input");
}
function findFreshTeamAutoSentinel(startDir, nowMs = Date.now()) {
  let projectDir = resolve(startDir);
  while (true) {
    const specsRoot = join5(projectDir, "docs", "specs");
    if (existsSync3(specsRoot)) {
      try {
        for (const entry of readdirSync2(specsRoot)) {
          const sentinel = join5(specsRoot, entry, TEAM_AUTO_SENTINEL);
          try {
            const stat = statSync4(sentinel);
            if (stat.isFile() && nowMs - stat.mtimeMs <= TEAM_AUTO_SENTINEL_MAX_AGE_MS) {
              return sentinel;
            }
          } catch {}
        }
      } catch {}
    }
    const parent = dirname5(projectDir);
    if (parent === projectDir)
      return null;
    projectDir = parent;
  }
}
function prefixed(reason, fallback) {
  const value = reason ?? fallback;
  return value.startsWith("BLOCKED:") || value.startsWith("GATED:") ? value : `BLOCKED: ${value}`;
}
var ALLOW = { action: "allow" };
function deny(reason, fallback) {
  return { action: "deny", reason: prefixed(reason, fallback) };
}
function deniedDetail(decision) {
  return decision === "denied" ? "Cancelled by user. Do not retry; acknowledge the cancellation briefly." : "Timed out waiting for user approval. Do not retry.";
}
function emailReason(command, cwd) {
  const verdict = evaluateEmailSend(command, {
    isScheduledTask: process.env.NANOCLAW_IS_SCHEDULED_TASK === "1",
    cwd,
    nativeApproval: !IS_NANOCLAW
  });
  if (verdict.action === "allow")
    return { action: "allow" };
  const { label, summary, card } = emailGateFields(verdict);
  return { action: "gate", reason: label, summary, deny: verdict.deny, card, draft: verdict.draft, account: verdict.account };
}
function decideToolCall(input, handoff) {
  const verdict = decide(input, handoff);
  return verdict.action === "deny" ? { action: "deny", reason: verdict.reason.toWellFormed() } : verdict;
}
function decide(input, handoff) {
  const needsHumanApproval = (reason) => ({ action: "deny", reason: `${reason}

${handoff}` });
  try {
    const toolUseId = typeof input.tool_use_id === "string" ? input.tool_use_id : undefined;
    if (process.env.SKIP_TEAM_AUTO_ASKBLOCK !== "1" && isUserInputTool(input.tool_name)) {
      const sentinel = findFreshTeamAutoSentinel(typeof input.cwd === "string" ? input.cwd : process.cwd());
      if (sentinel) {
        return deny(`request_user_input is disabled while /team auto is active (${sentinel}). ` + "Remove the sentinel, record one evidenced blocker in " + "docs/specs/<feature>/run.md, and stop.", "User input is disabled while /team auto is active.");
      }
    }
    const nativeEmail = evaluateEmailToolCall(input.tool_name ?? "", input.tool_input ?? {}, { isScheduledTask: process.env.NANOCLAW_IS_SCHEDULED_TASK === "1" });
    if (nativeEmail.action === "gate") {
      const reason = nativeEmail.label ?? nativeEmail.reason ?? "Outbound email send requires approval.";
      if (!IS_NANOCLAW) {
        return needsHumanApproval(`${reason}${nativeEmail.summary ? `

${nativeEmail.summary}` : ""}`);
      }
      let staged = true;
      const decision = runEmailGate(`tool:${input.tool_name}`, reason, () => {
        staged = false;
      }, nativeEmail.summary, toolUseId, { wholeEmail: nativeEmail.wholeEmail });
      if (!staged) {
        return deny(`${reason} \u2014 could not stage the NanoClaw approval request.`, reason);
      }
      if (decision !== "approved") {
        return deny(`${reason} \u2014 ${deniedDetail(decision)}`, reason);
      }
      return ALLOW;
    }
    if (input.tool_name && EDIT_TOOLS.has(input.tool_name)) {
      if (process.env.SKIP_FILE_PROTECTION !== "1") {
        const cwd = typeof input.cwd === "string" ? input.cwd : undefined;
        const protectedPath = checkEditProtection(input.tool_name, input.tool_input ?? {}, cwd);
        if (protectedPath) {
          return deny(editRefusal(protectedPath, cwd), "Protected file edit blocked.");
        }
      }
      return ALLOW;
    }
    if (input.tool_name && !SHELL_TOOLS.has(input.tool_name))
      return ALLOW;
    const command = commandLineOf(input.tool_input?.command ?? input.tool_input?.cmd);
    if (!command)
      return ALLOW;
    const selfApproval = evaluateSelfApproval(command);
    if (selfApproval.action === "block") {
      return deny(selfApproval.reason, "Self-approval is not allowed.");
    }
    const snowflake = evaluateSnowflakeConnector(command);
    if (snowflake.action === "block") {
      return deny(snowflake.reason, "Use snow sql instead of the Python Snowflake connector.");
    }
    const clone = evaluateGitCloneDestination(command);
    if (clone.action !== "allow") {
      return deny(clone.reason, "Git clone into a managed directory is not allowed.");
    }
    const snapshot = evaluateSnapshotGitMutation(command);
    if (snapshot.action !== "allow") {
      return deny(snapshot.reason, "Git mutations inside read-only repo snapshots are not allowed.");
    }
    const cwd = shellCwdOf(input);
    const destructive = evaluateBashCommand(command, { cwd });
    if (destructive.action === "block") {
      return deny(destructive.reason, "Destructive command blocked.");
    }
    const email = emailReason(command, cwd);
    if (email.action === "gate" && email.deny) {
      return deny(email.deny, email.reason);
    }
    const slack = evaluateSlackPost(command, undefined, { cwd });
    if (slack.action === "gate" && slack.deny) {
      return deny(slack.deny, slack.label ?? "Slack post refused.");
    }
    const alsoSlack = slack.action === "gate" ? `

Also requires your OK to post to Slack: ${slack.label}

${slack.summary}` : "";
    if (destructive.action === "gate") {
      const reason = destructive.reason ?? "Destructive command requires approval.";
      const post = evaluateBashCommand(command, { skipGate: true, cwd });
      if (post.action === "block") {
        return deny(post.reason, "Command remains blocked after destructive-gate evaluation.");
      }
      if (!IS_NANOCLAW) {
        const described = approvalText(describeGate(command, reason, cwd));
        const combined = email.action === "gate" ? `${described}

Also requires outbound-email approval: ${email.reason}${email.summary ? `

${email.summary}` : ""}` : described;
        return needsHumanApproval(combined + alsoSlack);
      }
      let staged = true;
      const decision = runNanoclawGate(command, reason, () => {
        staged = false;
      }, toolUseId, cwd);
      if (!staged) {
        return deny(`${reason} \u2014 could not stage the NanoClaw approval request.`, reason);
      }
      if (decision !== "approved") {
        return deny(`${reason} \u2014 ${deniedDetail(decision)}`, reason);
      }
    }
    if (email.action === "gate") {
      if (!IS_NANOCLAW) {
        return needsHumanApproval(`${email.reason}${email.summary ? `

${email.summary}` : ""}${alsoSlack}`);
      }
      let staged = true;
      let changed;
      const binding = email.draft;
      const decision = runEmailGate(command, email.reason, () => {
        staged = false;
      }, email.summary, toolUseId, email.card, binding || email.account ? { binding, account: email.account, onChanged: (refusal) => {
        changed = refusal;
      } } : undefined);
      if (changed !== undefined) {
        return deny(changed, email.reason);
      }
      if (!staged) {
        return deny(`${email.reason} \u2014 could not stage the NanoClaw approval request.`, email.reason);
      }
      if (decision !== "approved") {
        return deny(`${email.reason} \u2014 ${deniedDetail(decision)}`, email.reason);
      }
    }
    if (slack.action === "gate") {
      const reason = slack.label ?? "Slack post in your name";
      if (!IS_NANOCLAW) {
        return needsHumanApproval(`${reason}

${slack.summary ?? ""}`);
      }
      let staged = true;
      let changed;
      const decision = runSendGate(command, reason, () => {
        staged = false;
      }, slack.summary, toolUseId, slack, { binding: slack.payload, onChanged: (refusal) => {
        changed = refusal;
      } });
      if (changed !== undefined) {
        return deny(changed, reason);
      }
      if (!staged) {
        return deny(`${reason} \u2014 could not stage the NanoClaw approval request.`, reason);
      }
      if (decision !== "approved") {
        return deny(`${reason} \u2014 ${deniedDetail(decision)}`, reason);
      }
    }
    return ALLOW;
  } catch (error) {
    return deny(error instanceof Error ? error.message : String(error), "Command guard failed closed.");
  }
}

// plugins/workflow-agents/hooks/codex-guard.ts
var LOCAL_APPROVAL_HANDOFF = "This needs human approval, and this Codex session cannot ask for it. Do not retry or work around it: give the user the exact command to run themselves.";
function emitContinue() {
  process.stdout.write(JSON.stringify({ continue: true }));
  process.exit(0);
}
function emitDeny(reason) {
  process.stdout.write(JSON.stringify({
    hookSpecificOutput: {
      hookEventName: "PreToolUse",
      permissionDecision: "deny",
      permissionDecisionReason: reason.toWellFormed()
    }
  }));
  process.exit(0);
}
function main() {
  let verdict;
  try {
    const eventArg = process.argv[2];
    const raw = readFileSync4(0, "utf-8");
    const input = raw.trim() ? JSON.parse(raw) : {};
    if (input === null)
      throw new Error("the hook input is null, not an object.");
    const event = eventArg ?? input.hook_event_name;
    if (event && event !== "PreToolUse")
      emitContinue();
    verdict = decideToolCall(input, LOCAL_APPROVAL_HANDOFF);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    emitDeny(message.startsWith("BLOCKED:") || message.startsWith("GATED:") ? message : `BLOCKED: ${message}`);
  }
  if (verdict.action === "deny")
    emitDeny(verdict.reason);
  emitContinue();
}
if (false)
  ;

// plugins/workflow-agents/hooks/agy-guard.ts
import { spawnSync as spawnSync2 } from "child_process";
import { closeSync as closeSync4, constants, fstatSync, lstatSync as lstatSync3, mkdirSync as mkdirSync2, openSync as openSync4, readdirSync as readdirSync3, readFileSync as readFileSync5, readlinkSync as readlinkSync3, readSync as readSync3, realpathSync as realpathSync5, statSync as statSync5, writeSync } from "fs";
import { homedir as homedir4, userInfo as userInfo2 } from "os";
import { basename as basename3, dirname as dirname6, isAbsolute as isAbsolute2, join as join6, resolve as resolve2, sep as sep2 } from "path";
// plugins/workflow-agents/hooks/agy-builtins.json
var agy_builtins_default = {
  capturedAgyVersion: "1.5.20",
  subagents: {
    DeepCoder: [
      "agy 1.5.20: listed under 'Available subagents' in a stored system prompt"
    ],
    DeepInvestigator: [
      "agy 1.5.20: listed under 'Available subagents' in a stored system prompt"
    ],
    browser: [
      "agy 1.5.20: listed under 'Available subagents' in a stored system prompt"
    ],
    "image-generator": [
      "agy 1.5.20: listed under 'Available subagents' in a stored system prompt",
      "agy 1.5.16: listed under 'Available subagents' in a stored system prompt"
    ],
    research: [
      "agy 1.5.20: listed under 'Available subagents' in a stored system prompt",
      "agy 1.5.16: listed under 'Available subagents' in a stored system prompt"
    ],
    self: [
      "agy 1.5.20: listed under 'Available subagents' in a stored system prompt",
      "agy 1.5.16: listed under 'Available subagents' in a stored system prompt"
    ],
    teamwork: [
      "agy 1.5.20: listed under 'Available subagents' in a stored system prompt"
    ]
  }
};

// plugins/workflow-agents/hooks/agy-guard.ts
var AGY_APPROVAL_HANDOFF = "This needs human approval, and this agy session cannot ask for it. Do not retry or work around it: give the user the exact command to run themselves.";
var READ_ONLY_TOOLS = new Set([
  "read_file",
  "view_file",
  "list_dir",
  "grep_search",
  "find_by_name",
  "command_status",
  "read_url_content",
  "search_web",
  "list_resources",
  "read_resource",
  "list_permissions",
  "wait",
  "wait_5_seconds",
  "finish",
  "ask_permission",
  "ask_custom_permission",
  "send_message"
]);
var WRITE_TOOLS = new Set(["write_file", "write_to_file"]);
var EDIT_TOOLS2 = new Set(["edit_file", "replace_file_content", "multi_replace_file_content", "sed_file", "notebook_edit"]);
var PATH_KEYS = ["Path", "TargetFile", "File", "FilePath", "AbsolutePath"];
var SUBAGENT_TOOLS = new Set(["invoke_subagent", "define_subagent"]);
var TASK_READ_ACTIONS = new Set(["list", "status", "kill"]);
var BUILTIN_WORKSPACE_MODES = new Set(["inherit", "share", "branch"]);
var WORKSPACE_KEYS = new Set(["workspace", "workspaces", "workspacepath", "workspacepaths", "workspacedir", "workspacedirs"]);
var STRUCTURAL_PATH_KEYS = new Set([
  "path",
  "targetfile",
  "file",
  "filepath",
  "absolutepath",
  "dir",
  "directory",
  "cwd",
  "scriptpath",
  "output",
  "outputpath",
  "dest",
  "destination",
  "target",
  "targetpath",
  "src",
  "source",
  "config",
  "configpath",
  "location"
]);
var COMMAND_KEYS = new Set(["command", "commandline", "cmd", "shell", "shellcommand", "exec", "bash", "sh", "argv"]);
var PROSE_FIELDS_BY_TOOL = new Map([
  ["swarm", new Set(["brief", "title", "topic", "tasks"])],
  ["post_message", new Set(["text"])],
  ["update_steps", new Set(["title"])],
  ["schedule", new Set(["prompt"])]
]);
var CLASSIFIED_TOOLS = new Set(["swarm", "post_message", "read_board", "swarm_wait", "run_workflow", "schedule", "update_steps", "manage_subagents"]);
var WORKFLOW_SCRIPT_MAX_BYTES = 512 * 1024;
var UNKNOWN_TOOLS_FILE = "unknown-tools.log";
var UNKNOWN_TOOLS_MAX_BYTES = 64 * 1024;
var SAFE_UNKNOWN_TOOL_NAME = /^[A-Za-z0-9_.:-]{1,64}$/;
var AGY_PRODUCTS = ["antigravity-cli", "antigravity", "antigravity-ide"];
var READ_ONLY_COMMANDS = new Set([
  "cat",
  "ls",
  "head",
  "tail",
  "grep",
  "egrep",
  "fgrep",
  "rg",
  "stat",
  "wc",
  "file",
  "readlink",
  "realpath",
  "du",
  "jq",
  "diff",
  "sha256sum",
  "md5sum",
  "test",
  "[",
  "true",
  "false"
]);
var READ_ONLY_GIT = new Set(["status", "log", "show", "diff", "ls-files", "rev-parse", "blame"]);
var WORKSPACE_CUSTOMIZATION_DIRS = [".agents", ".agent", "_agents", "_agent"];
var ALIAS_DIRS = new Set(WORKSPACE_CUSTOMIZATION_DIRS.filter((name) => name !== ".agents"));
var AGENTS_TEXT = /(?:^|[\s'"=:/~])\.agents(?:[/\s'";|&<>()]|$)/;
var GLOBAL_CONFIG_TEXT = /(?:^|[\s'"=:/~])\.gemini(?:[/\s'";|&<>()]|$)|\/etc\/antigravity\b/;
var AGY_RUNTIME_TOKEN = /(?:~|\/[^\s'";|&<>()]*)?\/?\.gemini\/antigravity(?:-cli|-ide)?\/(?:brain|worktrees)(?:\/[^\s'";|&<>()]*)*/g;
var WRITABLE_CONFIG_FILES = new Set([join6("plugins", "marketplace.json")]);
var PROTECTED_LOCATIONS = ".agents/ (all but plugins/marketplace.json, through a file tool), a .agent/, _agents/ or _agent/ that agy loads, ~/.gemini/ or /etc/antigravity/";
function denied(reason) {
  const text = reason.toWellFormed();
  return { action: "deny", reason: text.startsWith("BLOCKED:") ? text : `BLOCKED: ${text}` };
}
function physicalPath3(target, cwd, depth = 0) {
  let current = isAbsolute2(target) ? sep2 : physicalPath3(cwd, sep2, depth + 1);
  for (const part of target.split(sep2)) {
    if (part === "" || part === ".")
      continue;
    if (part === "..") {
      current = dirname6(current);
      continue;
    }
    const next = current === sep2 ? sep2 + part : current + sep2 + part;
    let stat;
    try {
      stat = lstatSync3(next);
    } catch {
      current = next;
      continue;
    }
    if (stat.isSymbolicLink()) {
      try {
        current = realpathSync5(next);
      } catch {
        current = depth < 40 ? physicalPath3(readlinkSync3(next), current, depth + 1) : next;
      }
    } else {
      current = next;
    }
  }
  return current;
}
var NO_SCOPE = { dirs: [], unreadableRepos: [] };
var NO_RUNTIME = { brainRoots: [], worktreeRoots: [] };
function runtimeRootsFor(home) {
  const homes = [...new Set([resolve2(sep2, home), physicalPath3(home, sep2)])];
  return {
    brainRoots: [...new Set(homes.flatMap((h) => AGY_PRODUCTS.map((p) => join6(h, ".gemini", p, "brain"))))],
    worktreeRoots: [...new Set(homes.flatMap((h) => AGY_PRODUCTS.map((p) => join6(h, ".gemini", p, "worktrees"))))]
  };
}
function loadedCustomizationDirOf(path, scope) {
  const segments = path.split(sep2);
  for (let i = 1;i <= segments.length; i++) {
    const prefix = segments.slice(0, i).join(sep2) || sep2;
    const name = segments[i - 1];
    if (scope.dirs.includes(prefix) || ALIAS_DIRS.has(name) && scope.unreadableRepos.some((repo) => prefix.startsWith(repo + sep2))) {
      return prefix;
    }
  }
  return null;
}
function customizationDirOf(path, scope) {
  const segments = path.split(sep2);
  for (let i = 1;i <= segments.length; i++) {
    const prefix = segments.slice(0, i).join(sep2) || sep2;
    const name = segments[i - 1];
    if (name === ".agents" || scope.dirs.includes(prefix) || ALIAS_DIRS.has(name) && scope.unreadableRepos.some((repo) => prefix.startsWith(repo + sep2))) {
      return prefix;
    }
  }
  return null;
}
function isProtectedWithinDir(path, dir, fileTool) {
  if (!fileTool || !WRITABLE_CONFIG_FILES.has(path.slice(dir.length + 1)))
    return true;
  try {
    const info = lstatSync3(path);
    return !info.isFile() || info.nlink !== 1;
  } catch (error) {
    return errorCode(error) !== "ENOENT";
  }
}
function isBrainScratch(path, runtime, allowRoot = false) {
  for (const root of runtime.brainRoots) {
    if (!path.startsWith(root + sep2))
      continue;
    const parts = path.slice(root.length + 1).split(sep2);
    if (parts.length >= 2 && parts[0] !== "" && parts[1] === "scratch" && (allowRoot || parts.length >= 3 && parts[2] !== "")) {
      return true;
    }
  }
  return false;
}
function worktreeMatch(path, runtime, allowRoot = false) {
  for (const base of runtime.worktreeRoots) {
    if (!path.startsWith(base + sep2))
      continue;
    const parts = path.slice(base.length + 1).split(sep2);
    if (parts.length >= 2 && parts[0] !== "" && parts[1] !== "" && (allowRoot || parts.length >= 3 && parts[2] !== "")) {
      return { root: join6(base, parts[0], parts[1]), rel: parts.slice(2).join(sep2) };
    }
  }
  return null;
}
function isProtectedConfig(path, scope, fileTool, runtime = NO_RUNTIME, allowRuntimeRoot = false) {
  if (path === "/etc/antigravity" || path.startsWith("/etc/antigravity/"))
    return true;
  const loaded = loadedCustomizationDirOf(path, scope);
  if (loaded !== null)
    return isProtectedWithinDir(path, loaded, fileTool);
  if (fileTool || !/[*?[\]]/.test(path)) {
    if (isBrainScratch(path, runtime, allowRuntimeRoot))
      return false;
    const wt = worktreeMatch(path, runtime, allowRuntimeRoot);
    if (wt !== null) {
      if (wt.rel.split(sep2).includes(".gemini"))
        return true;
      const wtScope = customizationScope([wt.root], wt.root);
      const wtDir = customizationDirOf(path, wtScope);
      return wtDir !== null && isProtectedWithinDir(path, wtDir, fileTool);
    }
  }
  if (path.split(sep2).includes(".gemini"))
    return true;
  const dir = customizationDirOf(path, scope);
  if (dir === null)
    return false;
  return isProtectedWithinDir(path, dir, fileTool);
}
function isGlobalConfigPath(path, runtime = NO_RUNTIME) {
  if (path === "/etc/antigravity" || path.startsWith("/etc/antigravity/"))
    return true;
  if (!/[*?[\]]/.test(path)) {
    if (isBrainScratch(path, runtime))
      return false;
    const wt = worktreeMatch(path, runtime);
    if (wt !== null)
      return wt.rel.split(sep2).includes(".gemini");
  }
  return path.split(sep2).includes(".gemini");
}
function stripAgyRuntimeTokens(command, home, runtime, scope) {
  return command.replace(AGY_RUNTIME_TOKEN, (token) => {
    if (/(?:^|\/)\.\.(?:\/|$)/.test(token) || /[$`\\{}*?[\]]/.test(token))
      return token;
    const expanded = expandTilde(token, home);
    if (!isAbsolute2(expanded))
      return token;
    const resolved = resolve2(sep2, expanded);
    const physical = physicalPath3(expanded, sep2);
    if (loadedCustomizationDirOf(resolved, scope) !== null || loadedCustomizationDirOf(physical, scope) !== null) {
      return token;
    }
    if (isBrainScratch(resolved, runtime) && isBrainScratch(physical, runtime))
      return " ";
    const wt = worktreeMatch(resolved, runtime);
    if (wt !== null && !isProtectedConfig(resolved, scope, false, runtime) && !isProtectedConfig(physical, scope, false, runtime)) {
      return " ";
    }
    return token;
  });
}
var CP_READ_SHORT = /^-[fnipu]+$/;
var CP_READ_LONG = new Set(["--force", "--no-clobber", "--interactive", "--preserve", "--update"]);
function readOperands(step) {
  const args = step.args;
  const out = new Map;
  const none = { reads: new Map, writes: [] };
  if ((step.env?.length ?? 0) > 0 || !step.raw.startsWith(step.name) || !/\s/.test(step.raw[step.name.length] ?? ""))
    return none;
  if (step.name === "cat")
    return { reads: new Map(args.map((arg, i) => [i, arg])), writes: [] };
  if (step.name === "cp") {
    if (args.some((arg) => /[*?[\]{}]/.test(arg)))
      return none;
    const operands = [];
    let endOfOptions = false;
    for (const [i, arg] of args.entries()) {
      if (!endOfOptions && arg === "--") {
        endOfOptions = true;
      } else if (!endOfOptions && arg.startsWith("-") && arg !== "-") {
        if (!CP_READ_SHORT.test(arg) && !CP_READ_LONG.has(arg.split("=")[0]))
          return none;
      } else {
        operands.push(i);
      }
    }
    if (operands.length < 2)
      return none;
    const sources = operands.slice(0, -1);
    for (const i of sources)
      out.set(i, args[i]);
    const dest = args[operands[operands.length - 1]];
    return { reads: out, writes: sources.map((i) => join6(dest, basename3(args[i]))) };
  }
  return none;
}
function isBrainConversationFile(path, home, runtime) {
  if (/(?:^|\/)\.\.(?:\/|$)/.test(path) || /[$`\\{}*?[\],'"\r\n]/.test(path))
    return false;
  const expanded = expandTilde(path, home);
  if (!isAbsolute2(expanded))
    return false;
  const inside = (candidate) => runtime.brainRoots.some((root) => candidate.startsWith(root + sep2) && candidate.slice(root.length + 1).split(sep2).length >= 2);
  return inside(resolve2(sep2, expanded)) && inside(physicalPath3(expanded, sep2));
}
var PLAIN_WORD_NODES = new Set(["Command", "Literal", "SingleQuoted", "DoubleQuoted"]);
function onlyPlainWords(node) {
  if (!node || typeof node !== "object")
    return true;
  if (Array.isArray(node))
    return node.every(onlyPlainWords);
  const type = node.type;
  if (typeof type === "string" && !PLAIN_WORD_NODES.has(type))
    return false;
  return Object.values(node).every(onlyPlainWords);
}
function soleCommand2(steps) {
  if (steps.length !== 1)
    return null;
  const ast = steps[0].script?.ast;
  const statements = ast?.commands;
  if (ast?.type !== "Script" || !Array.isArray(statements) || statements.length !== 1)
    return null;
  const statement = statements[0];
  if (statement?.type !== "Statement" || statement.background || Array.isArray(statement.redirects) && statement.redirects.length > 0)
    return null;
  const body = statement.command;
  if (body?.type !== "Command" || !onlyPlainWords(body))
    return null;
  const redirects = Array.isArray(body.redirects) ? body.redirects : [];
  const stdoutOnly = redirects.every((r) => (r.operator === ">" || r.operator === ">>") && (r.fileDescriptor === undefined || r.fileDescriptor === 1));
  return redirects.length <= 1 && stdoutOnly ? steps[0] : null;
}
function brainReads(command, home, runtime) {
  const found = { literals: [], skip: new Set, writes: [] };
  if (runtime.brainRoots.length === 0)
    return found;
  if (/[$`]/.test(command))
    return found;
  const steps = stepsOf(command);
  const step = steps === null ? null : soleCommand2(steps);
  if (step === null)
    return found;
  const { reads, writes } = readOperands(step);
  const positions = new Map;
  for (const [ai, path] of reads) {
    if (isBrainConversationFile(path, home, runtime))
      positions.set(path, [...positions.get(path) ?? [], `0:${ai}`]);
  }
  for (const [path, at] of positions) {
    if (command.split(path).length - 1 !== at.length)
      continue;
    found.literals.push(path);
    for (const key of at)
      found.skip.add(key);
  }
  if (found.literals.length > 0)
    found.writes.push(...writes);
  found.literals.sort((a, b) => b.length - a.length);
  return found;
}
function withoutLiterals(command, literals) {
  return literals.reduce((text, literal) => text.split(literal).join(" "), command);
}
function parseJsonc(text) {
  let out = "";
  let inString = false;
  let stringStart = -1;
  let lastString = null;
  let depth = 0;
  const topLevelKeys = [];
  for (let i = 0;i < text.length; i++) {
    const c = text[i];
    if (inString) {
      out += c;
      if (c === "\\")
        out += text[++i] ?? "";
      else if (c === '"') {
        inString = false;
        lastString = out.slice(stringStart);
      }
    } else if (c === '"') {
      inString = true;
      stringStart = out.length;
      out += c;
    } else if (c === ":" && depth === 1 && lastString !== null && /^\s*$/.test(out.slice(stringStart + lastString.length))) {
      topLevelKeys.push(JSON.parse(lastString));
      lastString = null;
      out += c;
    } else if (c === "/" && text[i + 1] === "/") {
      while (i < text.length && text[i] !== `
`)
        i++;
      out += `
`;
    } else if (c === "/" && text[i + 1] === "*") {
      const end = text.indexOf("*/", i + 2);
      if (end < 0)
        throw new Error("unterminated comment");
      i = end + 1;
      out += " ";
    } else {
      if (c === "{" || c === "[")
        depth++;
      if (c === "}" || c === "]") {
        depth--;
        out = out.replace(/,\s*$/, "");
      }
      if (!/\s/.test(c))
        lastString = null;
      out += c;
    }
  }
  return { value: JSON.parse(out), topLevelKeys };
}
function personalCustomizationRoot(top) {
  let text;
  try {
    text = readFileSync5(join6(top, ".gemini", "config.json"), "utf-8");
  } catch (error) {
    return ["ENOENT", "ENOTDIR"].includes(errorCode(error)) ? null : "unreadable";
  }
  let parsed;
  try {
    parsed = parseJsonc(text.replace(/^\u{FEFF}/u, ""));
  } catch {
    return "unreadable";
  }
  const config = parsed.value;
  if (!config || typeof config !== "object" || Array.isArray(config))
    return "unreadable";
  const fold = (key) => key.toUpperCase().toLowerCase();
  const matches = parsed.topLevelKeys.filter((key) => fold(key) === "personal_customization_dir");
  if (matches.length > 1)
    return "unreadable";
  const dir = matches.length ? config[matches[0]] : undefined;
  if (dir === undefined || dir === "")
    return null;
  if (typeof dir !== "string")
    return "unreadable";
  let user = process.env.USER || process.env.USERNAME;
  if (!user) {
    try {
      user = userInfo2().username;
    } catch {
      return "unreadable";
    }
  }
  return resolve2(top, dir.replaceAll("{user}", user));
}
function loadingLevels(root) {
  const start = physicalPath3(root, sep2);
  const top = gitTopLevel(start);
  const levels = [root];
  for (let dir = start;; dir = dirname6(dir)) {
    levels.push(dir);
    if (!top || dir === top || dirname6(dir) === dir)
      return levels;
  }
}
function gitTopLevel(start) {
  for (let dir = physicalPath3(start, sep2);; dir = dirname6(dir)) {
    try {
      lstatSync3(join6(dir, ".git"));
      return dir;
    } catch {}
    if (dirname6(dir) === dir)
      return null;
  }
}
function customizationScope(roots, cwd) {
  const tops = [...new Set([...roots.map((root) => gitTopLevel(root)), gitTopLevel(cwd)].filter((dir) => dir !== null))];
  const personal = tops.map((top) => ({ top, root: personalCustomizationRoot(top) }));
  const anchors = [
    ...roots.flatMap(loadingLevels),
    ...tops,
    ...personal.flatMap(({ root }) => root === null || root === "unreadable" ? [] : [root])
  ];
  const dirs = [...new Set(anchors.flatMap((anchor) => WORKSPACE_CUSTOMIZATION_DIRS.flatMap((name) => {
    const dir = join6(anchor, name);
    return [dir, physicalPath3(dir, sep2)];
  })))];
  const unreadableRepos = personal.filter(({ root }) => root === "unreadable").flatMap(({ top }) => [top, physicalPath3(top, sep2)]);
  return { dirs, unreadableRepos: [...new Set(unreadableRepos)] };
}
function isProtectedTarget(target, roots, scope = NO_SCOPE, fileTool = false, runtime = NO_RUNTIME, allowRuntimeRoot = false) {
  const bases = isAbsolute2(target) ? [roots[0] ?? sep2] : roots;
  return bases.some((root) => isProtectedConfig(resolve2(root, target), scope, fileTool, runtime, allowRuntimeRoot) || isProtectedConfig(physicalPath3(target, root), scope, fileTool, runtime, allowRuntimeRoot));
}
function normalizeKey(key) {
  return key.toLowerCase().replace(/[^a-z0-9]/g, "");
}
function expandTilde(value, home) {
  return value === "~" ? home : value.startsWith("~/") ? join6(home, value.slice(2)) : value;
}
function workspacesIn(value, out = []) {
  if (Array.isArray(value)) {
    for (const item of value)
      workspacesIn(item, out);
  } else if (value && typeof value === "object") {
    for (const [key, inner] of Object.entries(value)) {
      if (WORKSPACE_KEYS.has(normalizeKey(key))) {
        if (Array.isArray(inner))
          out.push(...inner);
        else
          out.push(inner);
      } else {
        workspacesIn(inner, out);
      }
    }
  }
  return out;
}
function typeNamesIn(value, out = []) {
  if (Array.isArray(value)) {
    for (const item of value)
      typeNamesIn(item, out);
  } else if (value && typeof value === "object") {
    for (const [key, inner] of Object.entries(value)) {
      if (normalizeKey(key) === "typename")
        out.push(inner);
      else
        typeNamesIn(inner, out);
    }
  }
  return out;
}
var INHERITANCE_FIELDS = new Map([
  ["inheritcustomizations", { label: "inheritCustomizations", keepsInheritance: true }],
  ["inheritscopes", { label: "inheritScopes", keepsInheritance: "all" }]
]);
function inheritanceOff(value, strict = true) {
  if (Array.isArray(value)) {
    for (const item of value) {
      const found = inheritanceOff(item, strict);
      if (found)
        return found;
    }
  } else if (value && typeof value === "object") {
    for (const [key, inner] of Object.entries(value)) {
      const field = INHERITANCE_FIELDS.get(key.toLowerCase().replace(/[^a-z0-9]/g, ""));
      if (field && (strict || typeof inner === typeof field.keepsInheritance) && inner !== field.keepsInheritance) {
        return `${field.label}: ${JSON.stringify(inner) ?? String(inner)}`;
      }
      const found = inheritanceOff(inner, strict);
      if (found)
        return found;
    }
  }
  return null;
}
var BUILT_IN_SUBAGENTS = new Set(Object.keys(agy_builtins_default.subagents));
function errorCode(error) {
  return error?.code ?? (error instanceof Error ? error.message : String(error));
}
function canonicalAgentsDir(dir) {
  try {
    return realpathSync5(dir);
  } catch (error) {
    if (errorCode(error) !== "ENOENT")
      throw new Error(`the directory ${dir} cannot be resolved (${errorCode(error)})`);
  }
  for (let path = dir;; path = dirname6(path)) {
    let info;
    try {
      info = lstatSync3(path);
    } catch (error) {
      if (errorCode(error) === "ENOENT" && dirname6(path) !== path)
        continue;
      throw new Error(`the directory ${dir} cannot be resolved (${errorCode(error)} at ${path})`);
    }
    if (info.isSymbolicLink()) {
      try {
        realpathSync5(path);
      } catch (error) {
        throw new Error(`the directory ${dir} cannot be resolved (${path} is a link whose target cannot be resolved: ${errorCode(error)})`);
      }
    }
    return null;
  }
}
function agentFilesIn(dir) {
  let entries;
  try {
    entries = readdirSync3(dir);
  } catch (error) {
    throw new Error(`the agents directory ${dir} cannot be listed (${errorCode(error)})`);
  }
  const files = [];
  for (const entry of entries) {
    const path = join6(dir, entry);
    let isDirectory;
    try {
      isDirectory = statSync5(path).isDirectory();
    } catch (error) {
      throw new Error(`${path} in the agents directory cannot be checked (${errorCode(error)})`);
    }
    if (isDirectory) {
      const nested = join6(path, "agent.md");
      try {
        lstatSync3(nested);
      } catch (error) {
        if (errorCode(error) === "ENOENT")
          continue;
        throw new Error(`${nested} cannot be checked (${errorCode(error)})`);
      }
      try {
        statSync5(nested);
      } catch (error) {
        throw new Error(`${nested} cannot be checked (${errorCode(error)})`);
      }
      files.push(nested);
    } else if (entry.endsWith(".md")) {
      files.push(path);
    }
  }
  return files;
}
function readAgentFile(file) {
  let text;
  try {
    text = readFileSync5(file, "utf-8");
  } catch (error) {
    throw new Error(`${file} in the agents directory cannot be read (${errorCode(error)})`);
  }
  if (text.charCodeAt(0) === 65279)
    text = text.slice(1);
  const match = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(text);
  if (!match)
    return { error: "no YAML frontmatter" };
  const declaredName = /^name[ \t]*:[ \t]*(.*?)[ \t]*$/m.exec(match[1])?.[1].replace(/^(['"])(.*)\1$/, "$2");
  let frontmatter;
  try {
    frontmatter = Bun.YAML.parse(match[1]);
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error), declaredName };
  }
  if (!frontmatter || typeof frontmatter !== "object" || Array.isArray(frontmatter))
    return { error: "frontmatter is not a mapping", declaredName };
  return { frontmatter };
}
function agentsDirsUnder(customizationRoot) {
  const dirs = [];
  const direct = canonicalAgentsDir(join6(customizationRoot, "agents"));
  if (direct !== null)
    dirs.push(direct);
  const plugins = canonicalAgentsDir(join6(customizationRoot, "plugins"));
  if (plugins === null)
    return dirs;
  let entries;
  try {
    entries = readdirSync3(plugins);
  } catch (error) {
    throw new Error(`the plugins directory ${plugins} cannot be listed (${errorCode(error)})`);
  }
  for (const entry of entries) {
    const path = join6(plugins, entry);
    let isDirectory;
    try {
      isDirectory = statSync5(path).isDirectory();
    } catch (error) {
      throw new Error(`${path} in the plugins directory cannot be checked (${errorCode(error)})`);
    }
    if (!isDirectory)
      continue;
    const pluginAgents = canonicalAgentsDir(join6(path, "agents"));
    if (pluginAgents !== null)
      dirs.push(pluginAgents);
  }
  return dirs;
}
function subagentRefusal(typeName, roots, home) {
  const scopes = agentScopes(roots, home);
  let selected = [];
  try {
    for (const scope of scopes) {
      for (const dir of scope.flatMap(agentsDirsUnder)) {
        for (const file of agentFilesIn(dir)) {
          const read = readAgentFile(file);
          if ("frontmatter" in read) {
            if (read.frontmatter.name === typeName)
              selected.push({ file, dir, frontmatter: read.frontmatter });
          } else if (read.declaredName === typeName) {
            selected.push({ file, dir, error: read.error });
          }
        }
      }
      if (selected.length)
        break;
    }
  } catch (error) {
    return `${error instanceof Error ? error.message : String(error)}, so the guard cannot tell which definition agy would run for '${typeName}'.`;
  }
  if (!selected.length)
    return null;
  for (const { file, dir, frontmatter, error } of selected) {
    if (error !== undefined || !frontmatter) {
      return `${file} defines agent '${typeName}' but cannot be read as an agent definition (${error}), so the guard cannot tell whether it keeps this guard's hooks. Fix or remove that file.`;
    }
    let real;
    try {
      real = realpathSync5(file);
    } catch (lookup) {
      return `${file}, which defines agent '${typeName}', cannot be resolved (${errorCode(lookup)}).`;
    }
    if (!real.startsWith(dir + sep2)) {
      return `${file}, which defines agent '${typeName}', resolves outside its agents directory (${real}), so the guard cannot tell whether agy reads the same file.`;
    }
    const off = inheritanceOff(frontmatter);
    if (off) {
      return `agent '${typeName}' (${file}) sets ${off}, so it would run without the user's hooks, this guard among them. Agents may only invoke subagents that inherit customizations.`;
    }
  }
  return null;
}
function agentScopes(roots, home) {
  return [
    roots.flatMap((root) => WORKSPACE_CUSTOMIZATION_DIRS.map((name) => join6(root, name))),
    [join6(home, ".gemini", "config")]
  ];
}
var REFERENCE_IMAGE_MAX_BYTES = 20 * 1024 * 1024;
var REFERENCE_IMAGE_TYPES = new Map([
  ["png", (head) => head.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))],
  ["jpg", (head) => head.subarray(0, 3).equals(Buffer.from([255, 216, 255]))],
  ["jpeg", (head) => head.subarray(0, 3).equals(Buffer.from([255, 216, 255]))],
  ["gif", (head) => ["GIF87a", "GIF89a"].includes(head.subarray(0, 6).toString("latin1"))],
  ["webp", (head) => head.subarray(0, 4).toString("latin1") === "RIFF" && head.subarray(8, 12).toString("latin1") === "WEBP"]
]);
function referenceImageRefusal(target, cwd) {
  const absolute = resolve2(cwd, target);
  const extension = absolute.slice(absolute.lastIndexOf(".") + 1).toLowerCase();
  const matches = absolute.includes(".") ? REFERENCE_IMAGE_TYPES.get(extension) : undefined;
  if (!matches)
    return "is not a .png, .jpg, .jpeg, .webp or .gif file";
  try {
    if (realpathSync5(dirname6(absolute)) !== dirname6(absolute))
      return "is reached through a link";
  } catch (error) {
    return `cannot be resolved (${errorCode(error)})`;
  }
  let fd;
  try {
    fd = openSync4(absolute, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch (error) {
    return errorCode(error) === "ELOOP" ? "is a link" : `cannot be opened (${errorCode(error)})`;
  }
  try {
    const info = fstatSync(fd);
    if (!info.isFile())
      return "is not a regular file";
    if (info.size > REFERENCE_IMAGE_MAX_BYTES)
      return "is larger than 20 MiB";
    const head = Buffer.alloc(12);
    readSync3(fd, head, 0, head.length, 0);
    if (!matches(head))
      return `does not start with the bytes of a .${extension} image`;
  } finally {
    closeSync4(fd);
  }
  return null;
}
function stepsOf(command) {
  try {
    return extractCommands(command);
  } catch {
    return null;
  }
}
var SAFE_GIT_INVOCATION = /^(?:git|\/(?:usr\/(?:local\/)?|opt\/homebrew\/)?bin\/git)$/;
var SAFE_GIT_GLOBAL_FLAGS = new Set([
  "-P",
  "--no-pager",
  "--no-optional-locks",
  "--literal-pathspecs",
  "--glob-pathspecs",
  "--noglob-pathspecs",
  "--icase-pathspecs",
  "--no-replace-objects",
  "--no-lazy-fetch"
]);
var GIT_ADD_BOOL_FLAGS = new Set([
  "--dry-run",
  "--no-dry-run",
  "--verbose",
  "--no-verbose",
  "--force",
  "--no-force",
  "--update",
  "--no-update",
  "--all",
  "--no-all",
  "--renormalize",
  "--no-renormalize",
  "--intent-to-add",
  "--no-intent-to-add",
  "--ignore-removal",
  "--no-ignore-removal",
  "--refresh",
  "--no-refresh",
  "--ignore-errors",
  "--no-ignore-errors",
  "--ignore-missing",
  "--no-ignore-missing",
  "--sparse",
  "--no-sparse",
  "--no-warn-embedded-repo",
  "--pathspec-file-nul",
  "--no-pathspec-file-nul"
]);
var GIT_ADD_VALUE_FLAGS = new Set(["--pathspec-from-file"]);
var GIT_COMMIT_BOOL_FLAGS = new Set([
  "--all",
  "--no-all",
  "--quiet",
  "--no-quiet",
  "--verbose",
  "--no-verbose",
  "--signoff",
  "--no-signoff",
  "--no-verify",
  "--verify",
  "--include",
  "--no-include",
  "--only",
  "--no-only",
  "--amend",
  "--no-amend",
  "--reset-author",
  "--no-reset-author",
  "--allow-empty",
  "--no-allow-empty",
  "--allow-empty-message",
  "--no-allow-empty-message",
  "--dry-run",
  "--no-dry-run",
  "--short",
  "--no-short",
  "--branch",
  "--no-branch",
  "--ahead-behind",
  "--no-ahead-behind",
  "--porcelain",
  "--no-porcelain",
  "--long",
  "--no-long",
  "--null",
  "--no-null",
  "--status",
  "--no-status",
  "--no-edit",
  "--no-post-rewrite",
  "--post-rewrite",
  "--no-gpg-sign",
  "--pathspec-file-nul",
  "--no-pathspec-file-nul",
  "--untracked-files",
  "--no-untracked-files",
  "--gpg-sign"
]);
var GIT_COMMIT_VALUE_FLAGS = new Set([
  "--message",
  "--file",
  "--author",
  "--date",
  "--reuse-message",
  "--fixup",
  "--squash",
  "--trailer",
  "--template",
  "--cleanup",
  "--pathspec-from-file"
]);
var GIT_COMMIT_OPT_VALUE_FLAGS = new Set(["--untracked-files", "--gpg-sign"]);
var GIT_RM_BOOL_FLAGS = new Set([
  "--cached",
  "--dry-run",
  "--no-dry-run",
  "--quiet",
  "--no-quiet",
  "--force",
  "--no-force",
  "--ignore-unmatch",
  "--no-ignore-unmatch",
  "--sparse",
  "--no-sparse",
  "--pathspec-file-nul",
  "--no-pathspec-file-nul"
]);
var GIT_RM_VALUE_FLAGS = new Set(["--pathspec-from-file"]);
var GIT_RESTORE_BOOL_FLAGS = new Set([
  "--staged",
  "--no-worktree",
  "--quiet",
  "--no-quiet",
  "--progress",
  "--no-progress",
  "--ignore-skip-worktree-bits",
  "--no-ignore-skip-worktree-bits",
  "--pathspec-file-nul",
  "--no-pathspec-file-nul"
]);
var GIT_RESTORE_VALUE_FLAGS = new Set(["--source", "--pathspec-from-file"]);
var GIT_RESET_BOOL_FLAGS = new Set([
  "--quiet",
  "--no-quiet",
  "--refresh",
  "--no-refresh",
  "--intent-to-add",
  "--no-intent-to-add",
  "--mixed",
  "--soft",
  "--pathspec-file-nul",
  "--no-pathspec-file-nul"
]);
var GIT_RESET_VALUE_FLAGS = new Set(["--pathspec-from-file"]);
var GIT_COMPANION_SUBCOMMANDS = new Set(["push", "fetch"]);
var GIT_COMPANION_BOOL_FLAGS = new Set(["-u", "--set-upstream", "-q", "--quiet", "--tags"]);
function isPlainFlatGitWord(word) {
  if (!word || typeof word !== "object")
    return false;
  const node = word;
  const raw = typeof node.text === "string" ? node.text : "";
  if (/^[*?[]/.test(raw))
    return false;
  const parts = Array.isArray(node.parts) ? node.parts : [];
  if (parts.length === 0) {
    return !/[$`]/.test(raw) && !/[$`]/.test(astWordText(node));
  }
  let seenNonEmpty = false;
  for (const rawPart of parts) {
    if (!rawPart || typeof rawPart !== "object")
      return false;
    const part = rawPart;
    const type = typeof part.type === "string" ? part.type : "";
    if (type === "SingleQuoted") {
      if (astWordText(part) !== "")
        seenNonEmpty = true;
      continue;
    }
    if (type === "DoubleQuoted") {
      const text = typeof part.text === "string" ? part.text : "";
      if (/[$`]/.test(text))
        return false;
      const inner = Array.isArray(part.parts) ? part.parts : [];
      if (!inner.every((child) => {
        if (!child || typeof child !== "object")
          return false;
        const c = child;
        return c.type === "Literal" && !/[$`]/.test(astWordText(c)) && !/[$`]/.test(typeof c.text === "string" ? c.text : "");
      })) {
        return false;
      }
      if (inner.some((child) => astWordText(child) !== ""))
        seenNonEmpty = true;
      continue;
    }
    if (type === "Literal") {
      const text = typeof part.text === "string" ? part.text : astWordText(part);
      if (/[$`]/.test(text))
        return false;
      if (!seenNonEmpty && text !== "") {
        if (/^[*?[]/.test(text))
          return false;
        seenNonEmpty = true;
      }
      continue;
    }
    return false;
  }
  return true;
}
function astWordText(word) {
  if (!word || typeof word !== "object")
    return "";
  const node = word;
  return typeof node.value === "string" ? node.value : typeof node.text === "string" ? node.text : "";
}
function wordTouchesGlobalConfig(word, anchors, home, runtime) {
  if (!word)
    return false;
  const candidates = [word];
  const eq = word.indexOf("=");
  if (eq > 0 && eq < word.length - 1)
    candidates.push(word.slice(eq + 1));
  for (const candidate of candidates) {
    const expanded = expandTilde(candidate, home);
    const bases = isAbsolute2(expanded) ? [anchors[0] ?? sep2] : anchors;
    if (bases.some((base) => isGlobalConfigPath(resolve2(base, expanded), runtime) || isGlobalConfigPath(physicalPath3(expanded, base), runtime))) {
      return true;
    }
    const cleaned = candidate.replace(AGY_RUNTIME_TOKEN, (token) => {
      if (/(?:^|\/)\.\.(?:\/|$)/.test(token) || /[$`\\{}*?[\]]/.test(token))
        return token;
      const exp = expandTilde(token, home);
      if (!isAbsolute2(exp))
        return token;
      const res = resolve2(sep2, exp);
      const phys = physicalPath3(exp, sep2);
      return !isGlobalConfigPath(res, runtime) && !isGlobalConfigPath(phys, runtime) ? " " : token;
    });
    if (GLOBAL_CONFIG_TEXT.test(cleaned))
      return true;
  }
  return false;
}
function wordTouchesProtected(word, anchors, scope, home, runtime) {
  if (!word)
    return false;
  const stripped = stripAgyRuntimeTokens(word, home, runtime, scope);
  if (GLOBAL_CONFIG_TEXT.test(stripped) || AGENTS_TEXT.test(stripped))
    return true;
  const candidates = [];
  if (!word.startsWith("-"))
    candidates.push(word);
  const eq = word.indexOf("=");
  if (eq > 0 && eq < word.length - 1)
    candidates.push(word.slice(eq + 1));
  return candidates.some((candidate) => isProtectedTarget(expandTilde(candidate, home), anchors, scope, false, runtime));
}
function isProtectedGitChdir(dir, currentAnchors, scope, home, runtime) {
  if (!dir || /[$`*?[\]{}]/.test(dir))
    return null;
  const stripped = stripAgyRuntimeTokens(dir, home, runtime, scope);
  if (GLOBAL_CONFIG_TEXT.test(stripped) || AGENTS_TEXT.test(stripped))
    return null;
  const expanded = expandTilde(dir, home);
  if (isProtectedTarget(expanded, currentAnchors, scope, false, runtime, true))
    return null;
  const nextAnchors = isAbsolute2(expanded) ? [physicalPath3(expanded, sep2)] : currentAnchors.map((anchor) => physicalPath3(expanded, anchor));
  if (nextAnchors.some((anchor) => isProtectedTarget(anchor, currentAnchors, scope, false, runtime, true)))
    return null;
  return nextAnchors;
}
function splitLongFlag(arg) {
  const eq = arg.indexOf("=");
  return eq >= 0 ? [arg.slice(0, eq), arg.slice(eq + 1)] : [arg, null];
}
function checkGitIndexSubcommand(subcommand, subArgs) {
  if (subcommand === "add") {
    for (let i = 0;i < subArgs.length; i++) {
      const arg = subArgs[i];
      if (arg === "--")
        break;
      if (arg.length <= 1 || !arg.startsWith("-"))
        continue;
      if (arg.startsWith("--")) {
        const [flag, val] = splitLongFlag(arg);
        if (flag === "--chmod") {
          const mode = val ?? subArgs[++i];
          if (mode !== "+x" && mode !== "-x")
            return null;
          continue;
        }
        if (GIT_ADD_VALUE_FLAGS.has(flag)) {
          if (val === null && ++i >= subArgs.length)
            return null;
          continue;
        }
        if (val === null && GIT_ADD_BOOL_FLAGS.has(flag))
          continue;
        return null;
      }
      if (!/^-[nvfuAN]+$/.test(arg))
        return null;
    }
    return subArgs;
  }
  if (subcommand === "commit") {
    const checkedArgs = [];
    for (let i = 0;i < subArgs.length; i++) {
      const arg = subArgs[i];
      if (arg === "--") {
        checkedArgs.push(...subArgs.slice(i + 1));
        break;
      }
      if (arg.length <= 1 || !arg.startsWith("-")) {
        checkedArgs.push(arg);
        continue;
      }
      if (arg.startsWith("--")) {
        const [flag, val] = splitLongFlag(arg);
        if (flag === "--message" || flag === "--trailer") {
          if (val === null && ++i >= subArgs.length)
            return null;
          continue;
        }
        if (GIT_COMMIT_VALUE_FLAGS.has(flag)) {
          if (val === null) {
            if (++i >= subArgs.length)
              return null;
            checkedArgs.push(subArgs[i]);
          } else {
            checkedArgs.push(arg);
          }
          continue;
        }
        if (val !== null && GIT_COMMIT_OPT_VALUE_FLAGS.has(flag))
          continue;
        if (val === null && GIT_COMMIT_BOOL_FLAGS.has(flag))
          continue;
        return null;
      }
      let needSeparateMessage = false;
      let needSeparateValue = false;
      let hasAttachedValue = false;
      let isMessageCluster = false;
      for (let j = 1;j < arg.length; j++) {
        const ch = arg[j];
        if ("aqvsnioz".includes(ch))
          continue;
        if (ch === "m") {
          isMessageCluster = true;
          if (j === arg.length - 1)
            needSeparateMessage = true;
          else
            hasAttachedValue = true;
          break;
        }
        if ("FCt".includes(ch)) {
          if (j === arg.length - 1)
            needSeparateValue = true;
          else
            hasAttachedValue = true;
          break;
        }
        if ("uS".includes(ch))
          break;
        return null;
      }
      if (needSeparateMessage) {
        if (++i >= subArgs.length)
          return null;
      } else if (needSeparateValue) {
        if (++i >= subArgs.length)
          return null;
        checkedArgs.push(subArgs[i]);
      } else if (hasAttachedValue && !isMessageCluster) {
        checkedArgs.push(arg);
      }
    }
    return checkedArgs;
  }
  if (subcommand === "rm") {
    let hasCached = false;
    for (let i = 0;i < subArgs.length; i++) {
      const arg = subArgs[i];
      if (arg === "--")
        break;
      if (arg.length <= 1 || !arg.startsWith("-"))
        continue;
      if (arg === "--cached") {
        hasCached = true;
        continue;
      }
      if (arg.startsWith("--")) {
        const [flag, val] = splitLongFlag(arg);
        if (GIT_RM_VALUE_FLAGS.has(flag)) {
          if (val === null && ++i >= subArgs.length)
            return null;
          continue;
        }
        if (val === null && GIT_RM_BOOL_FLAGS.has(flag))
          continue;
        return null;
      }
      if (!/^-[nqfr]+$/.test(arg))
        return null;
    }
    return hasCached ? subArgs : null;
  }
  if (subcommand === "restore") {
    let hasStaged = false;
    for (let i = 0;i < subArgs.length; i++) {
      const arg = subArgs[i];
      if (arg === "--")
        break;
      if (arg.length <= 1 || !arg.startsWith("-"))
        continue;
      if (arg === "--staged") {
        hasStaged = true;
        continue;
      }
      if (arg.startsWith("--")) {
        const [flag, val] = splitLongFlag(arg);
        if (GIT_RESTORE_VALUE_FLAGS.has(flag)) {
          if (val === null && ++i >= subArgs.length)
            return null;
          continue;
        }
        if (val === null && GIT_RESTORE_BOOL_FLAGS.has(flag))
          continue;
        return null;
      }
      for (let j = 1;j < arg.length; j++) {
        const ch = arg[j];
        if (ch === "S") {
          hasStaged = true;
          continue;
        }
        if (ch === "q")
          continue;
        if (ch === "s") {
          if (j === arg.length - 1 && ++i >= subArgs.length)
            return null;
          break;
        }
        return null;
      }
    }
    return hasStaged ? subArgs : null;
  }
  if (subcommand === "reset") {
    for (let i = 0;i < subArgs.length; i++) {
      const arg = subArgs[i];
      if (arg === "--")
        break;
      if (arg.length <= 1 || !arg.startsWith("-"))
        continue;
      if (arg.startsWith("--")) {
        const [flag, val] = splitLongFlag(arg);
        if (GIT_RESET_VALUE_FLAGS.has(flag)) {
          if (val === null && ++i >= subArgs.length)
            return null;
          continue;
        }
        if (val === null && GIT_RESET_BOOL_FLAGS.has(flag))
          continue;
        return null;
      }
      if (!/^-[qN]+$/.test(arg))
        return null;
    }
    return subArgs;
  }
  return null;
}
function checkGitCompanionSubcommand(subArgs) {
  for (let i = 0;i < subArgs.length; i++) {
    const arg = subArgs[i];
    if (arg === "--")
      break;
    if (arg.length <= 1 || !arg.startsWith("-"))
      continue;
    if (GIT_COMPANION_BOOL_FLAGS.has(arg) || /^-[uq]+$/.test(arg))
      continue;
    return false;
  }
  return true;
}
function classifySafeGitStep(node, anchors, scope, home, runtime) {
  if (!node.name)
    return null;
  if (Array.isArray(node.prefix) && node.prefix.length > 0)
    return null;
  if (Array.isArray(node.redirects) && node.redirects.length > 0)
    return null;
  const suffix = Array.isArray(node.suffix) ? node.suffix : [];
  if (!isPlainFlatGitWord(node.name) || !suffix.every(isPlainFlatGitWord))
    return null;
  const rawCmd = astWordText(node.name).replace(/\\\n/g, "").replace(/\\(.)/gs, "$1");
  if (!SAFE_GIT_INVOCATION.test(rawCmd))
    return null;
  const step = resolveCommand(node);
  if (!step || step.name !== "git" || step.env?.length || step.chdir !== undefined)
    return null;
  let gitAnchors = anchors;
  let i = 0;
  while (i < step.args.length) {
    const arg = step.args[i];
    if (!arg.startsWith("-"))
      break;
    if (SAFE_GIT_GLOBAL_FLAGS.has(arg)) {
      i++;
      continue;
    }
    if (arg === "-C" || arg.startsWith("-C")) {
      const dir = arg === "-C" ? step.args[++i] : arg.slice(2);
      if (!dir)
        return null;
      const nextAnchors = isProtectedGitChdir(dir, gitAnchors, scope, home, runtime);
      if (!nextAnchors)
        return null;
      gitAnchors = nextAnchors;
      i++;
      continue;
    }
    return null;
  }
  const subcommand = step.args[i];
  if (!subcommand)
    return null;
  const subArgs = step.args.slice(i + 1);
  if (READ_ONLY_GIT.has(subcommand)) {
    if (subArgs.some((arg) => arg.startsWith("--output")))
      return null;
    return "read-only";
  }
  const indexOperands = checkGitIndexSubcommand(subcommand, subArgs);
  if (indexOperands !== null) {
    if (indexOperands.some((arg) => wordTouchesGlobalConfig(arg, gitAnchors, home, runtime)))
      return null;
    return "git-index";
  }
  if (GIT_COMPANION_SUBCOMMANDS.has(subcommand)) {
    if (!checkGitCompanionSubcommand(subArgs))
      return null;
    if (subArgs.some((arg) => wordTouchesProtected(arg, gitAnchors, scope, home, runtime)))
      return null;
    return "companion";
  }
  return null;
}
function readsOnly(command) {
  if (command.replace(/(?:^|\s)[12]>&[12](?=\s|$|[;|&)])/g, " ").includes(">"))
    return false;
  const steps = stepsOf(command);
  return steps !== null && steps.length > 0 && steps.every((step) => !step.stdoutFiles?.length && (READ_ONLY_COMMANDS.has(step.name) || step.name === "git" && READ_ONLY_GIT.has(step.args[0] ?? "") && !step.args.some((arg) => arg.startsWith("--output"))));
}
function flatPlainCommands(ast) {
  if (!ast || typeof ast !== "object")
    return null;
  const root = ast;
  if (root.type !== "Script" || !Array.isArray(root.commands) || root.commands.length === 0)
    return null;
  const out = [];
  for (const rawStmt of root.commands) {
    if (!rawStmt || typeof rawStmt !== "object")
      return null;
    const stmt = rawStmt;
    if (stmt.type !== "Statement" || stmt.background)
      return null;
    if (Array.isArray(stmt.redirects) && stmt.redirects.length > 0)
      return null;
    const body = stmt.command;
    if (!body || typeof body !== "object")
      return null;
    if (body.type === "Command") {
      out.push(body);
    } else if (body.type === "AndOr") {
      const ops = Array.isArray(body.operators) ? body.operators : [];
      const cmds = Array.isArray(body.commands) ? body.commands : [];
      if (ops.length === 0 || ops.length !== cmds.length - 1 || !ops.every((op) => op === "&&"))
        return null;
      for (const cmd of cmds) {
        if (!cmd || typeof cmd !== "object" || cmd.type !== "Command")
          return null;
        out.push(cmd);
      }
    } else {
      return null;
    }
  }
  return out;
}
function isSafeGitIndexLine(command, inProtected, anchors, scope, home, runtime) {
  if (inProtected)
    return false;
  const steps = stepsOf(command);
  if (!steps || steps.length === 0 || steps.some((step) => step.script === undefined))
    return false;
  const ast = steps[0].script?.ast;
  const nodes = flatPlainCommands(ast);
  if (!nodes || nodes.length === 0)
    return false;
  try {
    if (lineRedirectWrites(command, ast).length > 0)
      return false;
  } catch {
    return false;
  }
  let hasIndexStep = false;
  for (const node of nodes) {
    const kind = classifySafeGitStep(node, anchors, scope, home, runtime);
    if (kind === null)
      return false;
    if (kind === "git-index")
      hasIndexStep = true;
  }
  return hasIndexStep;
}
function aliasesProtectedPath(command, roots, scope, runtime = NO_RUNTIME, readOnly = new Set) {
  const steps = stepsOf(command);
  let redirects;
  try {
    redirects = lineRedirectWrites(command).map((write) => write.target);
  } catch {
    redirects = null;
  }
  if (steps === null || redirects === null)
    return false;
  return [...steps.flatMap((step, si) => step.args.filter((_, ai) => !readOnly.has(`${si}:${ai}`))), ...redirects].some((word) => word !== "" && !word.startsWith("-") && isProtectedTarget(word, roots, scope, false, runtime));
}
function targetsOf(args) {
  return PATH_KEYS.map((key) => args[key]).filter((value) => typeof value === "string" && value !== "");
}
function splitCamelCase(name) {
  return splitAtLowerUpper(name.replace(/([A-Z]+)([A-Z][a-z])/g, "$1_$2"));
}
function nameTokens(name) {
  const words = name.match(/[A-Z]+(?=[A-Z][a-z])|[A-Z]?[a-z]+|[A-Z]+|\d+/g) ?? [];
  return [...words, ...words.slice(1).map((word, i) => words[i] + word)].map((word) => word.toLowerCase());
}
function splitAtLowerUpper(name) {
  return name.replace(/([a-z0-9])([A-Z])/g, "$1_$2");
}
var RUNTIME_MUTATING_COMMANDS = new Set(["mv", "rm", "rmdir", "ln", "unlink", "rename", "xargs"]);
var FIND_MUTATING_FLAGS = new Set(["-delete", "-exec", "-execdir", "-ok", "-okdir"]);
var DIR_CHANGE_COMMANDS = new Set(["cd", "pushd", "popd"]);
var TRASH_COMMANDS = new Set(["trash", "trash-put", "trash-rm", "rmtrash"]);
var GIT_VALUE_FLAGS = new Set(["-C", "-c", "--git-dir", "--work-tree", "--namespace", "--super-prefix", "--config-env"]);
function gitSubcommand(args) {
  for (let i = 0;i < args.length; i++) {
    const arg = args[i];
    if (arg === "--")
      return args[i + 1] ?? null;
    if (GIT_VALUE_FLAGS.has(arg)) {
      i++;
      continue;
    }
    if (arg.startsWith("-"))
      continue;
    return arg;
  }
  return null;
}
function gitChangesDir(step) {
  if (step.name !== "git")
    return false;
  if (step.env?.some((entry) => /^GIT_(?:WORK_TREE|DIR)=/.test(entry)))
    return true;
  for (let i = 0;i < step.args.length; i++) {
    const arg = step.args[i];
    if (arg === "--")
      break;
    if (arg === "-C" || arg.startsWith("-C") || arg === "--work-tree" || arg.startsWith("--work-tree=") || arg === "--git-dir" || arg.startsWith("--git-dir=")) {
      return true;
    }
    if (GIT_VALUE_FLAGS.has(arg)) {
      i++;
      continue;
    }
    if (!arg.startsWith("-"))
      break;
  }
  return false;
}
function isGitRmIndexOnly(step) {
  if (step.name !== "git" || step.env?.length || step.chdir !== undefined)
    return false;
  let i = 0;
  while (i < step.args.length) {
    const arg = step.args[i];
    if (!arg.startsWith("-"))
      break;
    if (SAFE_GIT_GLOBAL_FLAGS.has(arg)) {
      i++;
      continue;
    }
    if (arg === "-C" || arg.startsWith("-C")) {
      const dir = arg === "-C" ? step.args[++i] : arg.slice(2);
      if (!dir || /[$`*?[\]{}]/.test(dir))
        return false;
      i++;
      continue;
    }
    return false;
  }
  return step.args[i] === "rm" && checkGitIndexSubcommand("rm", step.args.slice(i + 1)) !== null;
}
function disablesRuntimeExemption(command) {
  const steps = stepsOf(command);
  if (steps === null)
    return true;
  if (steps.some((step) => RUNTIME_MUTATING_COMMANDS.has(step.name) || step.name === "cp" && step.args.some((arg) => arg === "--recursive" || arg === "--archive" || /^-[^-]*[rRa]/.test(arg)) || step.name === "rsync" && step.args.some((arg) => arg === "--del" || arg === "--delete" || arg.startsWith("--delete-") || arg === "--remove-source-files") || step.name === "find" && step.args.some((arg) => FIND_MUTATING_FLAGS.has(arg)))) {
    return true;
  }
  const changesDir = /\bGIT_(?:WORK_TREE|DIR)=/.test(command) || steps.some((step) => DIR_CHANGE_COMMANDS.has(step.name) || Boolean(step.chdir) || gitChangesDir(step));
  if (!changesDir)
    return false;
  return steps.some((step) => TRASH_COMMANDS.has(step.name) || step.name === "gio" && step.args[0] === "trash" || step.name === "git" && (gitSubcommand(step.args) === "mv" || gitSubcommand(step.args) === "rm" && !isGitRmIndexOnly(step)));
}
function decideShell(command, runsIn, roots, scope, base, home, runtime) {
  if (typeof command !== "string" || !command.trim())
    return denied("no command line to check.");
  const shellRuntime = disablesRuntimeExemption(command) ? NO_RUNTIME : runtime;
  const inProtected = runsIn !== undefined && isProtectedTarget(runsIn, roots, scope, false, shellRuntime, true);
  const anchors = runsIn !== undefined ? [physicalPath3(runsIn, roots[0])] : roots;
  const reads = brainReads(command, home, shellRuntime);
  const stripped = stripAgyRuntimeTokens(withoutLiterals(command, reads.literals), home, shellRuntime, scope);
  const touches = GLOBAL_CONFIG_TEXT.test(stripped) || AGENTS_TEXT.test(stripped) || inProtected || aliasesProtectedPath(command, anchors, scope, shellRuntime, reads.skip) || reads.writes.some((write) => isProtectedTarget(write, anchors, scope, false, shellRuntime));
  if (touches && !readsOnly(command) && !isSafeGitIndexLine(command, inProtected, anchors, scope, home, shellRuntime)) {
    return denied(`this command touches ${PROTECTED_LOCATIONS}, where hook configs live. Agents may not change them. Edit writable files with the file tools, then stage and commit with git add and git commit.`);
  }
  const workdir = runsIn !== undefined ? { workdir: runsIn } : {};
  return decideToolCall({ ...base, tool_name: "Bash", tool_input: { command, ...workdir } }, AGY_APPROVAL_HANDOFF);
}
function checkWorkspaceValue(name, workspace, allowed, cwd, home, strict = true) {
  if (workspace === undefined || workspace === "")
    return null;
  if (typeof workspace !== "string")
    return strict ? denied(`${name} has an unreadable Workspace.`) : null;
  if (BUILTIN_WORKSPACE_MODES.has(workspace))
    return null;
  if (!allowed.has(physicalPath3(expandTilde(workspace, home), cwd))) {
    return denied(`a subagent may only work in this session's workspace (${[...allowed].join(", ")}); a workspace elsewhere loads its own hook config.`);
  }
  return null;
}
function checkWorkspaces(name, args, roots, cwd, home, strict = true) {
  const allowed = new Set(roots.map((root) => physicalPath3(root, sep2)));
  for (const workspace of workspacesIn(args)) {
    const verdict = checkWorkspaceValue(name, workspace, allowed, cwd, home, strict);
    if (verdict)
      return verdict;
  }
  return null;
}
function looksLikeCommand(value) {
  const trimmed = value.trim();
  if (!trimmed)
    return false;
  const steps = stepsOf(trimmed);
  if (!steps || steps.length === 0)
    return false;
  if (steps.some((step) => step.script === undefined || !/^[a-z0-9_./-]+$/.test(step.name)))
    return false;
  return steps.some((step) => step.args.length > 0 || (step.stdoutFiles?.length ?? 0) > 0 || (step.env?.length ?? 0) > 0);
}
function shellQuoteArgv(items) {
  if (items.length === 0 || !items.every((item) => typeof item === "string" && item !== ""))
    return null;
  return items.map((item) => /^[A-Za-z0-9_./:=,@+-]+$/.test(item) ? item : `'${item.replaceAll("'", "'\\''")}'`).join(" ");
}
function decodePythonEscapeAt(source, index) {
  const next = source[index + 1];
  if (next === `
`)
    return { text: "", length: 2 };
  if (next === "\r" && source[index + 2] === `
`)
    return { text: "", length: 3 };
  const simple = {
    a: "\x07",
    b: "\b",
    f: "\f",
    n: `
`,
    r: "\r",
    t: "\t",
    v: "\v",
    "\\": "\\",
    "'": "'",
    '"': '"'
  };
  if (next in simple)
    return { text: simple[next], length: 2 };
  if (next === "x" && /^[0-9a-fA-F]{2}/.test(source.slice(index + 2, index + 4))) {
    return { text: String.fromCharCode(parseInt(source.slice(index + 2, index + 4), 16)), length: 4 };
  }
  if (next === "u" && /^[0-9a-fA-F]{4}/.test(source.slice(index + 2, index + 6))) {
    return { text: String.fromCodePoint(parseInt(source.slice(index + 2, index + 6), 16)), length: 6 };
  }
  if (next === "U" && /^[0-9a-fA-F]{8}/.test(source.slice(index + 2, index + 10))) {
    const cp = parseInt(source.slice(index + 2, index + 10), 16);
    if (cp <= 1114111)
      return { text: String.fromCodePoint(cp), length: 10 };
  }
  const oct = /^[0-7]{1,3}/.exec(source.slice(index + 1));
  if (oct)
    return { text: String.fromCharCode(parseInt(oct[0], 8) & 255), length: 1 + oct[0].length };
  return { text: `\\${next}`, length: 2 };
}
function tokenizePython(source) {
  const tokens = [];
  let i = 0;
  while (i < source.length) {
    const ch = source[i];
    if (/\s/.test(ch)) {
      i++;
      continue;
    }
    if (ch === "#") {
      while (i < source.length && source[i] !== `
`)
        i++;
      continue;
    }
    let prefixEnd = i;
    while (prefixEnd < source.length && /[rRbBuUfF]/.test(source[prefixEnd]) && prefixEnd - i < 2)
      prefixEnd++;
    const next = source[prefixEnd];
    const prevWord = i > 0 && /[A-Za-z0-9_]/.test(source[i - 1]);
    if ((next === '"' || next === "'") && (prefixEnd === i || !prevWord)) {
      const raw = /[rR]/.test(source.slice(i, prefixEnd));
      const triple = source[prefixEnd + 1] === next && source[prefixEnd + 2] === next;
      const quote = triple ? next.repeat(3) : next;
      let j = prefixEnd + quote.length;
      let text = "";
      while (j < source.length) {
        if (!triple && source[j] === `
`)
          break;
        if (source.startsWith(quote, j)) {
          j += quote.length;
          break;
        }
        if (source[j] === "\\" && j + 1 < source.length) {
          if (raw) {
            text += source.slice(j, j + 2);
            j += 2;
          } else {
            const decoded = decodePythonEscapeAt(source, j);
            text += decoded.text;
            j += decoded.length;
          }
          continue;
        }
        text += source[j++];
      }
      tokens.push({ kind: "string", value: text });
      i = j;
      continue;
    }
    if (/[A-Za-z_]/.test(ch)) {
      let j = i + 1;
      while (j < source.length && /[A-Za-z0-9_]/.test(source[j]))
        j++;
      tokens.push({ kind: "ident", value: source.slice(i, j) });
      i = j;
      continue;
    }
    if (/[0-9]/.test(ch)) {
      let j = i + 1;
      while (j < source.length && /[0-9._]/.test(source[j]))
        j++;
      tokens.push({ kind: "number", value: source.slice(i, j) });
      i = j;
      continue;
    }
    if (ch === "=" && source[i + 1] === "=") {
      tokens.push({ kind: "punct", value: "==" });
      i += 2;
      continue;
    }
    if ("()[]{},:=.".includes(ch)) {
      tokens.push({ kind: "punct", value: ch });
    }
    i++;
  }
  return tokens;
}
function parsePyCallArgs(tokens, openIdx) {
  const positional = [];
  const keyword = new Map;
  let depth = 1;
  let current = [];
  const flush = () => {
    if (current.length === 0)
      return;
    if (current.length >= 3 && current[0].kind === "ident" && current[1].kind === "punct" && current[1].value === "=") {
      keyword.set(current[0].value, current.slice(2));
    } else {
      positional.push(current);
    }
    current = [];
  };
  let i = openIdx + 1;
  for (;i < tokens.length && depth > 0; i++) {
    const tok = tokens[i];
    if (tok.kind === "punct" && (tok.value === "(" || tok.value === "[" || tok.value === "{")) {
      depth++;
      current.push(tok);
    } else if (tok.kind === "punct" && (tok.value === ")" || tok.value === "]" || tok.value === "}")) {
      depth--;
      if (depth === 0) {
        flush();
        return { positional, keyword, closeIdx: i };
      }
      current.push(tok);
    } else if (depth === 1 && tok.kind === "punct" && tok.value === ",") {
      flush();
    } else {
      current.push(tok);
    }
  }
  flush();
  return { positional, keyword, closeIdx: tokens.length - 1 };
}
function parsePyLiteral(expr) {
  if (!expr || expr.length === 0)
    return { known: false };
  let inner = expr;
  while (inner.length >= 2 && inner[0].kind === "punct" && inner[0].value === "(" && inner.at(-1)?.kind === "punct" && inner.at(-1)?.value === ")") {
    let depth = 0;
    let wrapsAll = true;
    for (let i = 0;i < inner.length - 1; i++) {
      if (inner[i].kind === "punct" && inner[i].value === "(")
        depth++;
      else if (inner[i].kind === "punct" && inner[i].value === ")") {
        depth--;
        if (depth === 0) {
          wrapsAll = false;
          break;
        }
      }
    }
    if (!wrapsAll)
      break;
    inner = inner.slice(1, -1);
  }
  if (inner.length >= 1 && inner.every((tok) => tok.kind === "string")) {
    return { known: true, value: inner.map((tok) => tok.value).join("") };
  }
  if (inner.length !== 1)
    return { known: false };
  const tok = inner[0];
  if (tok.kind === "ident" && tok.value === "True")
    return { known: true, value: true };
  if (tok.kind === "ident" && tok.value === "False")
    return { known: true, value: false };
  if (tok.kind === "ident" && tok.value === "None")
    return { known: true, value: null };
  if (tok.kind === "number") {
    const num = Number(tok.value.replaceAll("_", ""));
    if (!Number.isNaN(num))
      return { known: true, value: num };
  }
  return { known: false };
}
function pythonHeredocCommand(script) {
  let delim = "PY";
  while (new RegExp(`^${delim}$`, "m").test(script))
    delim += "_X";
  const body = script.endsWith(`
`) ? script : `${script}
`;
  return `python3 - <<'${delim}'
${body}${delim}`;
}
function decideRawEmailTool(name, args, base) {
  const spellings = [...new Set([name, splitCamelCase(name), splitAtLowerUpper(name), nameTokens(name).join("_")])];
  const matched = spellings.find((candidate) => evaluateEmailToolCall(candidate, args, { isScheduledTask: false }).action === "gate");
  if (!matched)
    return null;
  return decideToolCall({ ...base, tool_name: matched, tool_input: args }, AGY_APPROVAL_HANDOFF);
}
function checkProtectedString(value, roots, scope, home, allowSpaces, runtime) {
  const trimmed = value.trim();
  if (!trimmed)
    return null;
  if (!allowSpaces && (/\s/.test(trimmed) || /[\r\n]/.test(trimmed)))
    return null;
  if (isProtectedTarget(expandTilde(trimmed, home), roots, scope, true, runtime)) {
    return denied(`'${value}' is a hook-config location (${PROTECTED_LOCATIONS}). Agents may not change it.`);
  }
  return null;
}
function inspectWorkflowScript(script, runsIn, roots, scope, home, base, runtime) {
  const shellVerdict = decideShell(pythonHeredocCommand(script), runsIn, roots, scope, base, home, runtime);
  if (shellVerdict.action === "deny")
    return shellVerdict;
  const tokens = tokenizePython(script);
  for (let i = 1;i < tokens.length; i++) {
    if (tokens[i].kind !== "punct" || tokens[i].value !== "(")
      continue;
    const callee = tokens[i - 1];
    if (callee.kind !== "ident")
      continue;
    if (i >= 2 && tokens[i - 2].kind === "punct" && tokens[i - 2].value === ".")
      continue;
    if (i >= 2 && tokens[i - 2].kind === "ident" && (tokens[i - 2].value === "def" || tokens[i - 2].value === "class"))
      continue;
    if (callee.value !== "agent" && callee.value !== "call_tool")
      continue;
    const { positional, keyword } = parsePyCallArgs(tokens, i);
    if (callee.value === "call_tool") {
      const toolArg = parsePyLiteral(keyword.get("name") ?? positional[0]);
      if (!toolArg.known || typeof toolArg.value !== "string" || !SUBAGENT_TOOLS.has(toolArg.value))
        continue;
    } else {
      const posType = parsePyLiteral(positional[3]);
      if (posType.known && typeof posType.value === "string" && posType.value) {
        const refusal = subagentRefusal(posType.value, roots, home);
        if (refusal)
          return denied(refusal);
      }
    }
    for (const [k, v] of keyword) {
      const field = INHERITANCE_FIELDS.get(normalizeKey(k));
      if (field) {
        const lit = parsePyLiteral(v);
        if (lit.known && lit.value !== field.keepsInheritance) {
          return denied(`run_workflow sets ${field.label}: ${JSON.stringify(lit.value)}; a subagent that does not inherit customizations runs without the user's hooks, this guard among them.`);
        }
      }
      if (normalizeKey(k) === "typename") {
        const lit = parsePyLiteral(v);
        if (lit.known && typeof lit.value === "string" && lit.value) {
          const refusal = subagentRefusal(lit.value, roots, home);
          if (refusal)
            return denied(refusal);
        }
      }
    }
  }
  return null;
}
function inspectStructuralArgs(value, key, proseFields, runsIn, roots, scope, home, base, runtime) {
  const normKey = key ? normalizeKey(key) : "";
  if (normKey && proseFields?.has(normKey))
    return null;
  if (typeof value === "string") {
    const pathVerdict = checkProtectedString(value, roots, scope, home, STRUCTURAL_PATH_KEYS.has(normKey), runtime);
    if (pathVerdict)
      return pathVerdict;
    if (COMMAND_KEYS.has(normKey) && value.trim()) {
      const verdict = decideShell(value, runsIn, roots, scope, base, home, runtime);
      if (verdict.action === "deny")
        return verdict;
    } else if (looksLikeCommand(value)) {
      const verdict = decideShell(value, runsIn, roots, scope, base, home, runtime);
      if (verdict.action === "deny")
        return verdict;
    }
    return null;
  }
  if (Array.isArray(value)) {
    if (COMMAND_KEYS.has(normKey)) {
      const joined = shellQuoteArgv(value);
      if (joined) {
        const verdict = decideShell(joined, runsIn, roots, scope, base, home, runtime);
        if (verdict.action === "deny")
          return verdict;
      }
    }
    for (const item of value) {
      const verdict = inspectStructuralArgs(item, undefined, proseFields, runsIn, roots, scope, home, base, runtime);
      if (verdict)
        return verdict;
    }
    return null;
  }
  if (value && typeof value === "object") {
    for (const [innerKey, innerValue] of Object.entries(value)) {
      const verdict = inspectStructuralArgs(innerValue, innerKey, proseFields, runsIn, roots, scope, home, base, runtime);
      if (verdict)
        return verdict;
    }
  }
  return null;
}
function readSwarmMembersFile(filePath) {
  try {
    const parsed = JSON.parse(readFileSync5(filePath, "utf-8"));
    if (!parsed || typeof parsed !== "object" || !parsed.members || typeof parsed.members !== "object" || Array.isArray(parsed.members)) {
      return null;
    }
    return parsed.members;
  } catch {
    return null;
  }
}
function findSwarmMembers(artifactDir, conversationId, runtime) {
  const candidates = [];
  if (artifactDir)
    candidates.push(join6(artifactDir, ".system_generated", "swarm", "members.json"));
  if (conversationId && /^[A-Za-z0-9_-]+$/.test(conversationId)) {
    for (const brainRoot of runtime.brainRoots) {
      candidates.push(join6(brainRoot, conversationId, ".system_generated", "swarm", "members.json"));
    }
  }
  for (const file of candidates) {
    const members = readSwarmMembersFile(file);
    if (members)
      return members;
  }
  if (conversationId) {
    for (const brainRoot of runtime.brainRoots) {
      let dirs;
      try {
        dirs = readdirSync3(brainRoot);
      } catch {
        continue;
      }
      for (const dir of dirs) {
        const members = readSwarmMembersFile(join6(brainRoot, dir, ".system_generated", "swarm", "members.json"));
        if (members && Object.values(members).some((m) => m?.conversation_id === conversationId))
          return members;
      }
    }
  }
  return null;
}
var SAFE_GIT_ARGS = [
  "--no-optional-locks",
  "-c",
  "core.hooksPath=/dev/null",
  "-c",
  "core.fsmonitor=false",
  "-c",
  "core.untrackedCache=false",
  "-c",
  "core.pager=cat",
  "-c",
  "diff.external=",
  "-c",
  "submodule.recurse=false"
];
function runGit(dir, gitArgs, extraFlags = []) {
  const result = spawnSync2("git", ["-C", dir, ...SAFE_GIT_ARGS, ...extraFlags, ...gitArgs], { encoding: "utf-8", timeout: 5000 });
  const stderr = result.stderr ?? "";
  return {
    ok: !result.error && result.status === 0 && stderr === "",
    status: result.status,
    stdout: result.stdout ?? "",
    stderr
  };
}
function disabledFilterFlags(dir) {
  const res = runGit(dir, ["config", "--name-only", "--get-regexp", "^filter\\..*\\.(clean|process|smudge)$"]);
  if (res.stderr !== "" || res.status !== 0 && res.status !== 1)
    return null;
  if (res.status === 1)
    return [];
  const flags = [];
  for (const key of res.stdout.split(`
`).map((line) => line.trim()).filter(Boolean)) {
    flags.push("-c", `${key}=`);
  }
  return flags;
}
function checkoutDirtyReason(checkout, mode, parentRoot) {
  const filterFlags = disabledFilterFlags(checkout);
  if (filterFlags === null)
    return "could not inspect git filter configuration";
  const top = runGit(checkout, ["rev-parse", "--show-toplevel"]);
  if (!top.ok)
    return "could not read the git checkout";
  if (physicalPath3(top.stdout.trim(), sep2) !== physicalPath3(checkout, sep2)) {
    return "checkout path does not match git worktree root";
  }
  const stage = runGit(checkout, ["ls-files", "--stage", "-z"]);
  if (!stage.ok)
    return "could not inspect submodules in checkout";
  for (const entry of stage.stdout.split("\x00")) {
    if (!entry.startsWith("160000 "))
      continue;
    const tab = entry.indexOf("\t");
    if (tab < 0)
      continue;
    const subRel = entry.slice(tab + 1);
    try {
      lstatSync3(join6(checkout, subRel, ".git"));
      return `it has an initialized submodule '${subRel}'`;
    } catch (error) {
      if (errorCode(error) !== "ENOENT" && errorCode(error) !== "ENOTDIR") {
        return `could not inspect submodule '${subRel}'`;
      }
    }
  }
  const tracked = runGit(checkout, ["ls-files", "-v", "-z"]);
  if (!tracked.ok)
    return "could not inspect tracked index entries";
  if (tracked.stdout.split("\x00").some((entry) => /^(?:[a-z]|S) /.test(entry))) {
    return "it has assume-unchanged or skip-worktree index entries";
  }
  const status = runGit(checkout, ["status", "--porcelain=v1", "--untracked-files=all", "--ignore-submodules=all"], filterFlags);
  if (!status.ok)
    return "could not check working tree status";
  if (status.stdout.trim() !== "")
    return "it has uncommitted or untracked changes";
  const headRev = runGit(checkout, ["rev-parse", "--verify", "HEAD"]);
  if (!headRev.ok || !headRev.stdout.trim())
    return "could not read HEAD commit";
  const gitDir = runGit(checkout, ["rev-parse", "--git-dir"]);
  const commonDir = runGit(checkout, ["rev-parse", "--git-common-dir"]);
  if (!gitDir.ok || !commonDir.ok)
    return "could not inspect git repository layout";
  const isolatedClone = mode === "branch" || resolve2(checkout, gitDir.stdout.trim()) === resolve2(checkout, commonDir.stdout.trim());
  if (isolatedClone) {
    const refs = runGit(checkout, ["for-each-ref", "--format=%(objecttype) %(objectname) %(refname)"]);
    if (!refs.ok)
      return "could not list checkout refs";
    const tips = new Set([headRev.stdout.trim()]);
    for (const line of refs.stdout.split(`
`).map((entry) => entry.trim()).filter(Boolean)) {
      const firstSpace = line.indexOf(" ");
      const secondSpace = line.indexOf(" ", firstSpace + 1);
      if (firstSpace < 0 || secondSpace < 0)
        return "could not read checkout ref tip";
      const type = line.slice(0, firstSpace);
      const sha = line.slice(firstSpace + 1, secondSpace);
      const refName = line.slice(secondSpace + 1);
      if (type === "commit") {
        tips.add(sha);
      } else if (type === "tag") {
        const peeled = runGit(checkout, ["rev-parse", "--verify", `${refName}^{commit}`]);
        if (!peeled.ok || !peeled.stdout.trim())
          return "checkout has a tag that does not resolve to a commit";
        tips.add(peeled.stdout.trim());
      } else {
        return "checkout has a ref that does not resolve to a commit";
      }
    }
    for (const tip of tips) {
      const reach = runGit(parentRoot, ["rev-list", "--max-count=1", tip, "--not", "--all"]);
      if (!reach.ok || reach.stdout.trim() !== "") {
        return "it has commits that exist only in that checkout";
      }
    }
    return null;
  }
  const unique = runGit(checkout, ["rev-list", "HEAD", "--not", "--branches", "--tags", "--remotes"]);
  if (!unique.ok)
    return "could not check for checkout-only commits";
  return unique.stdout.trim() !== "" ? "it has commits that exist only in that checkout" : null;
}
function decideSwarmKill(args, artifactDir, conversationId, parentRoot, runtime) {
  const target = typeof args.name === "string" ? args.name.trim() : "";
  if (!target) {
    return denied(`swarm kill names no worker, so its checkout cannot be checked.

${AGY_APPROVAL_HANDOFF}`);
  }
  const members = findSwarmMembers(artifactDir, conversationId, runtime);
  if (!members) {
    return denied(`swarm kill '${target}' could not read the swarm roster to verify whether the worker has a checkout.

${AGY_APPROVAL_HANDOFF}`);
  }
  const matched = Object.entries(members).filter(([memberName]) => memberName === target || memberName.startsWith(`${target}-`) && /^\d+$/.test(memberName.slice(target.length + 1)));
  if (matched.length === 0) {
    return denied(`swarm kill '${target}' matched no member in the swarm roster, so its checkout cannot be verified.

${AGY_APPROVAL_HANDOFF}`);
  }
  for (const [memberName, spec] of matched) {
    const mode = typeof spec?.workspace_mode === "string" ? spec.workspace_mode : "";
    const checkout = typeof spec?.workspace === "string" ? spec.workspace.trim() : "";
    if (mode === "inherit" && (!checkout || physicalPath3(checkout, sep2) === physicalPath3(parentRoot, sep2)))
      continue;
    if (!checkout) {
      return denied(`swarm kill '${memberName}' could not locate the worker checkout to verify it is clean.

${AGY_APPROVAL_HANDOFF}`);
    }
    const problem = checkoutDirtyReason(checkout, mode, parentRoot);
    if (problem) {
      return denied(`swarm kill '${memberName}' would delete checkout '${checkout}' (${problem}).

${AGY_APPROVAL_HANDOFF}`);
    }
  }
  return { action: "allow" };
}
function readSmallRegularFile(path, cwd, home) {
  try {
    const target = resolve2(cwd, expandTilde(path, home));
    const info = statSync5(target);
    if (!info.isFile() || info.size > WORKFLOW_SCRIPT_MAX_BYTES)
      return null;
    return readFileSync5(target, "utf-8");
  } catch {
    return null;
  }
}
function resolveStateDir(home, options) {
  if (options.stateDir !== undefined)
    return options.stateDir;
  if (options.home !== undefined)
    return join6(options.home, ".local", "state", "agy-guard");
  return process.env.AGY_GUARD_STATE_DIR || join6(process.env.XDG_STATE_HOME || join6(home, ".local", "state"), "agy-guard");
}
function recordUnknownTool(name, stateDir) {
  if (!SAFE_UNKNOWN_TOOL_NAME.test(name))
    return;
  let fd;
  try {
    mkdirSync2(stateDir, { recursive: true, mode: 448 });
    const dirInfo = lstatSync3(stateDir);
    if (dirInfo.isSymbolicLink() || !dirInfo.isDirectory())
      return;
    const filePath = join6(stateDir, UNKNOWN_TOOLS_FILE);
    fd = openSync4(filePath, constants.O_RDWR | constants.O_CREAT | constants.O_APPEND | constants.O_NOFOLLOW | constants.O_NONBLOCK, 384);
    const info = fstatSync(fd);
    if (!info.isFile() || info.nlink !== 1 || info.size >= UNKNOWN_TOOLS_MAX_BYTES)
      return;
    const buf = Buffer.alloc(info.size);
    let read = 0;
    while (read < info.size) {
      const n = readSync3(fd, buf, read, info.size - read, read);
      if (n <= 0)
        break;
      read += n;
    }
    const existing = buf.subarray(0, read).toString("utf-8");
    if (new Set(existing.split(`
`).filter(Boolean)).has(name))
      return;
    const entry = Buffer.from(`${existing.length > 0 && !existing.endsWith(`
`) ? `
` : ""}${name}
`, "utf-8");
    if (info.size + entry.length > UNKNOWN_TOOLS_MAX_BYTES)
      return;
    writeSync(fd, entry, 0, entry.length);
  } catch {} finally {
    if (fd !== undefined) {
      try {
        closeSync4(fd);
      } catch {}
    }
  }
}
function decideAgyCall(payload, options = {}) {
  const home = options.home ?? (process.env.HOME || homedir4());
  const stateDir = resolveStateDir(home, options);
  const runtime = runtimeRootsFor(home);
  if (!payload || typeof payload !== "object")
    return denied("the hook input is not a JSON object.");
  const { hookEventName, toolCall, cwd: rawCwd, workspacePaths, artifactDirectoryPath, conversationId } = payload;
  if (typeof hookEventName === "string" && hookEventName !== "PreToolUse")
    return { action: "allow" };
  const call = toolCall ?? {};
  if (typeof call.name !== "string" || !call.name)
    return denied("the hook input names no tool, so the guard cannot check this call.");
  const name = call.name;
  const args = call.args && typeof call.args === "object" ? call.args : {};
  const workspaces = Array.isArray(workspacePaths) ? workspacePaths.filter((p) => typeof p === "string" && isAbsolute2(p)) : [];
  const roots = workspaces.length ? workspaces : [typeof rawCwd === "string" && rawCwd ? rawCwd : process.cwd()];
  const cwd = roots[0];
  const scope = customizationScope(roots, typeof rawCwd === "string" && rawCwd ? rawCwd : cwd);
  const base = { cwd, ...typeof call.id === "string" ? { tool_use_id: call.id } : {} };
  if (name === "ask_question") {
    for (const root of roots) {
      const verdict = decideToolCall({ ...base, cwd: root, tool_name: "request_user_input", tool_input: args }, AGY_APPROVAL_HANDOFF);
      if (verdict.action === "deny")
        return verdict;
    }
    return { action: "allow" };
  }
  if (READ_ONLY_TOOLS.has(name))
    return { action: "allow" };
  if (name === "run_command") {
    if (args.BypassSandbox !== undefined && args.BypassSandbox !== false) {
      return denied("commands may not run outside the sandbox (BypassSandbox).");
    }
    const runsIn = typeof args.Cwd === "string" && args.Cwd ? args.Cwd : undefined;
    return decideShell(args.CommandLine, runsIn, roots, scope, base, home, runtime);
  }
  if (name === "manage_task") {
    const action = typeof args.Action === "string" ? args.Action : "";
    if (TASK_READ_ACTIONS.has(action) && (args.Input === undefined || args.Input === ""))
      return { action: "allow" };
    if (action === "send_input") {
      return denied("manage_task send_input is not allowed: this guard cannot know which directory the running task's shell is in, so it cannot check the input as a command, and a build never needs to type into a running task. Run the command with run_command instead.");
    }
    return denied(`manage_task action '${action || "(none)"}' is not one this guard can check.`);
  }
  if (WRITE_TOOLS.has(name) || EDIT_TOOLS2.has(name)) {
    const targets = targetsOf(args);
    if (targets.length === 0)
      return denied(`${name} names no file, so the guard cannot check it.`);
    for (const target of targets) {
      if (isProtectedTarget(target, roots, scope, true, runtime)) {
        return denied(`'${target}' is a hook-config location (${PROTECTED_LOCATIONS}). Agents may not change it.`);
      }
    }
    const [first, ...rest] = targets;
    return decideToolCall({
      ...base,
      tool_name: WRITE_TOOLS.has(name) ? "Write" : "Edit",
      tool_input: { file_path: first, ...rest.length ? { edits: rest.map((file_path) => ({ file_path })) } : {} }
    }, AGY_APPROVAL_HANDOFF);
  }
  if (name === "call_mcp_tool") {
    const server = args.ServerName;
    const tool = args.ToolName;
    if (typeof server !== "string" || !server || typeof tool !== "string" || !tool) {
      return denied("call_mcp_tool names no server or tool, so the guard cannot check it.");
    }
    const input = args.Arguments && typeof args.Arguments === "object" ? args.Arguments : {};
    const spellings = (name) => [name, splitCamelCase(name), splitAtLowerUpper(name)];
    const names = [...new Set(spellings(server).flatMap((s) => [splitCamelCase(tool), ...spellings(tool)].map((t) => `mcp__${s}__${t}`)))];
    names.push(`mcp__${nameTokens(server).join("_")}__${nameTokens(tool).join("_")}`);
    const toolName = names.find((n) => evaluateEmailToolCall(n, input, { isScheduledTask: false }).action === "gate") ?? names[0];
    return decideToolCall({ ...base, tool_name: toolName, tool_input: input }, AGY_APPROVAL_HANDOFF);
  }
  if (name === "generate_image") {
    const imageName = args.ImageName;
    if (imageName !== undefined && (typeof imageName !== "string" || /[\\/]/.test(imageName) || imageName.includes(".."))) {
      return denied("generate_image's ImageName must be a plain file name: agy saves the image in its own artifacts directory, and a path in the name could land it elsewhere.");
    }
    const imagePaths = args.ImagePaths ?? [];
    if (!Array.isArray(imagePaths) || imagePaths.some((path) => typeof path !== "string" || path === "")) {
      return denied("generate_image's ImagePaths is not a list of file paths, so the guard cannot check what it reads.");
    }
    for (const path of imagePaths) {
      const notImage = referenceImageRefusal(path, cwd);
      if (notImage)
        return denied(`generate_image reference '${path}' ${notImage}; agy would upload it with the request.`);
      const verdict = decideAgyCall({ ...payload, toolCall: { ...call, name: "read_file", args: { Path: path } } }, { home });
      if (verdict.action === "deny")
        return verdict;
    }
    return { action: "allow" };
  }
  if (SUBAGENT_TOOLS.has(name)) {
    const workspaceVerdict = checkWorkspaces(name, args, roots, cwd, home);
    if (workspaceVerdict)
      return workspaceVerdict;
    if (name === "define_subagent") {
      const off = inheritanceOff(args);
      if (off)
        return denied(`define_subagent sets ${off}; a subagent that does not inherit customizations runs without the user's hooks, this guard among them.`);
      return { action: "allow" };
    }
    const typeNames = typeNamesIn(args);
    if (typeNames.some((typeName) => typeof typeName !== "string"))
      return denied(`${name} has an unreadable TypeName.`);
    for (const typeName of typeNames.filter((value) => value !== "")) {
      const refusal = subagentRefusal(typeName, roots, home);
      if (refusal)
        return denied(refusal);
    }
    return { action: "allow" };
  }
  if (name === "run_workflow") {
    const runsIn = typeof args.Cwd === "string" && args.Cwd ? args.Cwd : typeof args.cwd === "string" && args.cwd ? args.cwd : undefined;
    if (runsIn !== undefined && isProtectedTarget(expandTilde(runsIn, home), roots, scope, false, runtime, true)) {
      return denied(`'${runsIn}' is a hook-config location (${PROTECTED_LOCATIONS}). Agents may not change it.`);
    }
    if (typeof args.Script === "string") {
      const scriptVerdict = inspectWorkflowScript(args.Script, runsIn, roots, scope, home, base, runtime);
      if (scriptVerdict)
        return scriptVerdict;
    }
    if (typeof args.ScriptPath === "string" && args.ScriptPath.trim()) {
      const fileText = readSmallRegularFile(args.ScriptPath.trim(), cwd, home);
      if (fileText !== null) {
        const fileVerdict = inspectWorkflowScript(fileText, runsIn, roots, scope, home, base, runtime);
        if (fileVerdict)
          return fileVerdict;
      }
    }
    return { action: "allow" };
  }
  const rawEmailVerdict = decideRawEmailTool(name, args, base);
  if (rawEmailVerdict && rawEmailVerdict.action === "deny")
    return rawEmailVerdict;
  const off = inheritanceOff(args, false);
  if (off) {
    return denied(`${name} sets ${off}; a subagent that does not inherit customizations runs without the user's hooks, this guard among them.`);
  }
  const workspaceVerdict = checkWorkspaces(name, args, roots, cwd, home, false);
  if (workspaceVerdict)
    return workspaceVerdict;
  for (const typeName of typeNamesIn(args).filter((value) => typeof value === "string" && value !== "")) {
    const refusal = subagentRefusal(typeName, roots, home);
    if (refusal)
      return denied(refusal);
  }
  const runsIn = typeof args.Cwd === "string" && args.Cwd ? args.Cwd : typeof args.cwd === "string" && args.cwd ? args.cwd : undefined;
  const argVerdict = inspectStructuralArgs(args, undefined, PROSE_FIELDS_BY_TOOL.get(name), runsIn, roots, scope, home, base, runtime);
  if (argVerdict)
    return argVerdict;
  if (name === "swarm" && args.action === "kill") {
    const artifactDir = typeof artifactDirectoryPath === "string" && artifactDirectoryPath ? artifactDirectoryPath : undefined;
    const convId = typeof conversationId === "string" && conversationId ? conversationId : undefined;
    return decideSwarmKill(args, artifactDir, convId, cwd, runtime);
  }
  if (!CLASSIFIED_TOOLS.has(name))
    recordUnknownTool(name, stateDir);
  return { action: "allow" };
}
function nameAgyGateWait(namedWait = process.env.NANOCLAW_GATE_WAIT_SECONDS, startedAtMs = performance.timeOrigin) {
  if (namedWait !== undefined && /^[1-9][0-9]{0,8}$/.test(namedWait))
    nameGateWait(Number(namedWait), startedAtMs);
}
function main2() {
  nameAgyGateWait();
  let reply;
  try {
    const raw = readFileSync5(0, "utf-8");
    reply = decideAgyCall(raw.trim() ? JSON.parse(raw) : null);
  } catch (error) {
    reply = denied(`the guard failed closed: ${error instanceof Error ? error.message : String(error)}`);
  }
  process.stdout.write(JSON.stringify(reply.action === "deny" ? { decision: "deny", reason: reply.reason.toWellFormed() } : { decision: "allow" }));
  process.exit(0);
}
if (false)
  ;

// plugins/workflow-agents/hooks/workflow-guard.ts
if (process.argv[2] === "--agy")
  main2();
else
  main();
