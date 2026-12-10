//! Reference readers for the documents prick writes.
//!
//! A fuzz target that only checks "did not panic" proves very little about a
//! formatter. These readers are what lets a target check the property that
//! matters: the text a consumer reads back is the value that went in. Each is
//! written from the consumer's grammar, not from prick's formatter, and is
//! deliberately stricter than the consumer -- anything it cannot account for is
//! a failure, because a character the reference does not expect is a character
//! the real consumer might interpret.

use std::fmt::Write as _;

/// Reads a document of `export NAME=WORD` lines the way a POSIX shell does.
///
/// The word grammar is the part that matters: a single-quoted run is literal up
/// to the next `'`, newlines included; an unquoted backslash makes the next
/// character literal, and a backslash-newline is a line continuation that
/// disappears. **Every other unquoted character is refused**, because outside
/// quotes `$`, a backtick, a space, `;`, `|`, `*`, `~` and the rest are all
/// interpreted by the shell -- a formatter that lets one through has handed the
/// consumer's shell something to execute or expand.
///
/// # Errors
///
/// A description of the first thing a shell would not read as a plain
/// assignment of a literal.
pub fn read_shell_exports(document: &str) -> Result<Vec<(String, String)>, String> {
    let mut out = Vec::new();
    let mut chars = document.chars().peekable();

    while chars.peek().is_some() {
        for expected in "export ".chars() {
            match chars.next() {
                Some(ch) if ch == expected => {}
                other => return Err(format!("expected `export `, found {other:?}")),
            }
        }

        let mut name = String::new();
        loop {
            match chars.next() {
                Some('=') => break,
                Some(ch) if ch.is_ascii_alphanumeric() || ch == '_' => name.push(ch),
                other => {
                    return Err(format!("`{name}` is followed by {other:?}, not a name or `=`"));
                }
            }
        }
        if name.is_empty() || name.starts_with(|ch: char| ch.is_ascii_digit()) {
            return Err(format!("`{name}` is not a shell variable name"));
        }

        let mut value = String::new();
        loop {
            match chars.next() {
                None | Some('\n') => break,
                Some('\'') => loop {
                    match chars.next() {
                        Some('\'') => break,
                        Some(ch) => value.push(ch),
                        None => return Err(format!("`{name}`: unterminated single quote")),
                    }
                },
                Some('\\') => match chars.next() {
                    Some('\n') => {}
                    Some(ch) => value.push(ch),
                    None => return Err(format!("`{name}`: a backslash ends the document")),
                },
                Some(ch) => {
                    return Err(format!("`{name}`: {ch:?} reaches the shell unquoted"));
                }
            }
        }
        out.push((name, value));
    }

    Ok(out)
}

/// Whether a YAML reader accepts this character raw inside a double-quoted
/// scalar on one line, under both YAML 1.2 and YAML 1.1.
///
/// YAML 1.2 `nb-char` is `c-printable` minus the line breaks and the byte order
/// mark: tab, `0x20..=0x7E`, `0x85`, `0xA0..=0xD7FF`, `0xE000..=0xFFFD` and the
/// supplementary planes, minus `U+FEFF`. A reader refuses a stream holding
/// anything else. YAML 1.1 additionally treats `0x85`, `U+2028` and `U+2029` as
/// line breaks, which a double-quoted scalar folds into a space -- so a raw one
/// survives a 1.2 reader and is silently changed by a 1.1 reader.
pub fn yaml_raw_ok(ch: char) -> bool {
    let code = u32::from(ch);
    let printable = code == 0x09
        || (0x20..=0x7E).contains(&code)
        || code == 0x85
        || (0xA0..=0xD7FF).contains(&code)
        || (0xE000..=0xFFFD).contains(&code)
        || (0x1_0000..=0x10_FFFF).contains(&code);
    printable && !matches!(code, 0xFEFF | 0x85 | 0x2028 | 0x2029)
}

/// Reads one YAML double-quoted scalar from the front of `input`, returning the
/// value and what follows the closing quote.
///
/// Implements every escape YAML 1.2 defines for this style, so a valid escape
/// prick does not happen to emit is still read correctly.
///
/// # Errors
///
/// A description of the first character or escape a YAML reader would refuse
/// or read differently.
pub fn read_yaml_double_quoted(input: &str) -> Result<(String, &str), String> {
    let body = input.strip_prefix('"').ok_or("a scalar must open with `\"`")?;
    let mut value = String::new();
    let mut chars = body.char_indices();

    while let Some((index, ch)) = chars.next() {
        match ch {
            '"' => return Ok((value, &body[index + 1..])),
            '\\' => {
                let (_, escape) = chars.next().ok_or("a backslash ends the scalar")?;
                let simple = match escape {
                    '0' => Some('\0'),
                    'a' => Some('\u{7}'),
                    'b' => Some('\u{8}'),
                    't' | '\t' => Some('\t'),
                    'n' => Some('\n'),
                    'v' => Some('\u{b}'),
                    'f' => Some('\u{c}'),
                    'r' => Some('\r'),
                    'e' => Some('\u{1b}'),
                    ' ' => Some(' '),
                    '"' => Some('"'),
                    '/' => Some('/'),
                    '\\' => Some('\\'),
                    'N' => Some('\u{85}'),
                    '_' => Some('\u{a0}'),
                    'L' => Some('\u{2028}'),
                    'P' => Some('\u{2029}'),
                    _ => None,
                };
                if let Some(decoded) = simple {
                    value.push(decoded);
                    continue;
                }
                let width = match escape {
                    'x' => 2,
                    'u' => 4,
                    'U' => 8,
                    other => return Err(format!("`\\{other}` is not a YAML escape")),
                };
                let mut code = 0u32;
                for _ in 0..width {
                    let (_, digit) = chars.next().ok_or("a hex escape ends the scalar")?;
                    let nibble = digit.to_digit(16).ok_or(format!("{digit:?} is not hex"))?;
                    code = code * 16 + nibble;
                }
                value.push(char::from_u32(code).ok_or(format!("U+{code:X} is not a character"))?);
            }
            raw if yaml_raw_ok(raw) => value.push(raw),
            raw => return Err(format!("U+{:04X} appears raw", u32::from(raw))),
        }
    }

    Err("unterminated double-quoted scalar".to_owned())
}

/// Reads a document of `"KEY": "VALUE"` lines, one mapping entry per line.
///
/// # Errors
///
/// A description of the first line that is not exactly one such entry.
pub fn read_yaml_mapping(document: &str) -> Result<Vec<(String, String)>, String> {
    if document.is_empty() {
        return Ok(Vec::new());
    }
    let body = document.strip_suffix('\n').ok_or("the document must end with a newline")?;
    body.split('\n')
        .map(|line| {
            let (key, rest) = read_yaml_double_quoted(line)?;
            let rest =
                rest.strip_prefix(": ").ok_or(format!("no `: ` after the key in {line:?}"))?;
            let (value, rest) = read_yaml_double_quoted(rest)?;
            if rest.is_empty() {
                Ok((key, value))
            } else {
                Err(format!("{rest:?} after the value"))
            }
        })
        .collect()
}

/// What [`prick_core::redact::redact`] must produce, computed the slow way.
///
/// Every byte inside any occurrence of any non-empty secret -- occurrences may
/// overlap -- is covered, and each maximal covered run becomes one
/// placeholder. Nothing else changes.
pub fn reference_redact(haystack: &str, secrets: &[&str], placeholder: &str) -> String {
    let bytes = haystack.as_bytes();
    let mut covered = vec![false; bytes.len()];
    for secret in secrets.iter().filter(|secret| !secret.is_empty()) {
        let needle = secret.as_bytes();
        for start in 0..bytes.len() {
            if bytes[start..].starts_with(needle) {
                covered[start..start + needle.len()].fill(true);
            }
        }
    }

    let mut out = String::with_capacity(haystack.len());
    let mut in_run = false;
    for (index, ch) in haystack.char_indices() {
        // A secret is a whole string, so every occurrence starts and ends on a
        // character boundary and a character is covered entirely or not at all.
        if covered[index] {
            if !in_run {
                out.push_str(placeholder);
            }
            in_run = true;
        } else {
            out.push(ch);
            in_run = false;
        }
    }
    out
}

/// A printable rendering of a value for an assertion message: control
/// characters escaped, so a message about a newline does not contain one.
pub fn show(value: &str) -> String {
    let mut out = String::new();
    for ch in value.chars() {
        if ch.is_control() {
            let _ = write!(out, "\\u{{{:x}}}", u32::from(ch));
        } else {
            out.push(ch);
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_shell_reader_reads_single_quotes_and_escaped_quotes() {
        let read = read_shell_exports("export A='it'\\''s'\nexport B='a\nb'\n").unwrap();
        assert_eq!(read, [("A".into(), "it's".into()), ("B".into(), "a\nb".into())]);
    }

    #[test]
    fn the_shell_reader_refuses_anything_the_shell_would_interpret() {
        for document in ["export A=$x\n", "export A='a' b\n", "export A=`id`\n", "export A=~\n"] {
            assert!(read_shell_exports(document).is_err(), "{document:?} was accepted");
        }
        assert!(read_shell_exports("export A;id='x'\n").is_err());
        assert!(read_shell_exports("export A='x\n").is_err());
    }

    #[test]
    fn the_yaml_reader_decodes_every_escape_and_refuses_raw_line_breaks() {
        let read = read_yaml_mapping("\"K\": \"a\\x07\\u2028\\N\\\"\"\n").unwrap();
        assert_eq!(read, [("K".into(), "a\u{7}\u{2028}\u{85}\"".into())]);
        assert!(read_yaml_mapping("\"K\": \"a\u{2028}\"\n").is_err());
        assert!(read_yaml_mapping("\"K\": \"a\u{80}\"\n").is_err());
        assert!(read_yaml_mapping("\"K\": \"a\\q\"\n").is_err());
    }

    #[test]
    fn the_reference_redaction_covers_overlapping_occurrences() {
        assert_eq!(reference_redact("xababay", &["aba"], "#"), "x#y");
        assert_eq!(reference_redact("abcd", &["ab", "cd"], "#"), "#");
        assert_eq!(reference_redact("abc", &[""], "#"), "abc");
    }
}
