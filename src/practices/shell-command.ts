import { metadataLength } from "./shell-metadata";

/** Shell separators inside quoted arguments do not introduce a new command. */
export function invokesShellCommand(source: string, pattern: RegExp): boolean {
  let quote = "";
  let escaped = false;
  let comment = false;
  let command = "";

  for (const character of source) {
    if (comment && character !== "\n") {
      continue;
    }

    comment = false;

    if (escaped) {
      command += character;
      escaped = false;
    } else if (character === "\\" && quote !== "'") {
      escaped = true;
    } else if (quote) {
      command += character;

      if (character === quote) {
        quote = "";
      }
    } else if (character === "'" || character === '"' || character === "`") {
      quote = character;
      command += character;
    } else if (character === "#" && (!command || /\s$/u.test(command))) {
      if (pattern.test(command)) {
        return true;
      }

      comment = true;
      command = "";
    } else if (/[;&|()\n\r]/u.test(character)) {
      if (pattern.test(command)) {
        return true;
      }

      command = "";
    } else {
      command += character;
    }
  }

  return pattern.test(command);
}

/**
 * Command substitutions the splitter cannot see into: `$(` inside double
 * quotes and backticks. Unquoted `$(…)` is already split into its own commands.
 */
export function hidesCommandSubstitution(source: string): boolean {
  let quote = "";
  let escaped = false;
  let previous = "";
  let comment = false;
  let start = 0;
  let quoteStart = 0;
  let query = false;

  for (let index = 0; index < source.length; index++) {
    const character = source[index];

    if (comment) {
      // Quotes and backticks in a comment are text, not shell syntax.
      comment = character !== "\n";

      if (!comment) {
        start = index + 1;
      }

      previous = character;

      continue;
    }

    if (escaped) {
      escaped = false;
      previous = "";

      continue;
    }

    if (character === "\\" && quote !== "'") {
      escaped = true;
    } else if (character === "`" && quote !== "'") {
      return true;
    } else if (quote) {
      if (quote === '"' && character === "$" && source[index + 1] === "(") {
        const length = metadataLength(source, start, quoteStart, index);

        if (!length) {
          return true;
        }

        index += length - 1;
        previous = ")";
        query = true;

        continue;
      }

      if (character === quote) {
        quote = "";
      }
    } else if (character === "#" && (!previous || /[\s;&|()]/u.test(previous))) {
      comment = true;
    } else if (character === "'" || character === '"') {
      quoteStart = index;
      quote = character;
    } else if (/[;&|()\n\r]/u.test(character)) {
      start = index + 1;
    }

    previous = character;
  }

  return query && quote !== "";
}
