//! Checks on posted files before cake_pb_cp reads them. Each is text: UTF-8
//! with no control characters but tab, line feed and carriage return. A
//! model is one s-expression (brackets and blank space are its only
//! delimiters: no comments, no strings), nested at most `MAX_DEPTH` deep.
//! A kernel proof starts with VeriPB's proof header.

/// The deepest bracket nesting a model may have (an `.scp` uses about 4).
pub const MAX_DEPTH: usize = 32;
/// How a kernel proof starts.
pub const PROOF_HEADER: &str = "pseudo-Boolean proof version ";

/// `bytes` as text, or what is wrong with it.
fn text<'a>(bytes: &'a [u8], what: &str) -> Result<&'a str, String> {
    let text = std::str::from_utf8(bytes).map_err(|e| format!("the {what} is not UTF-8 text (at byte {})", e.valid_up_to()))?;
    match text.char_indices().find(|&(_, c)| c.is_control() && !matches!(c, '\t' | '\n' | '\r')) {
        Some((i, c)) => Err(format!("the {what} has a control character (U+{:04X}) at byte {i}", c as u32)),
        None => Ok(text),
    }
}

/// A model: one s-expression of text.
pub fn model(bytes: &[u8]) -> Result<(), String> {
    let text = text(bytes, "model")?;
    let start = text.len() - text.trim_start().len();
    if !text[start..].starts_with('(') {
        return Err("the model is not an s-expression: it must start with '('".into());
    }
    let mut depth = 0usize;
    for (i, c) in text.char_indices().skip_while(|&(i, _)| i < start) {
        match c {
            '(' => {
                depth += 1;
                if depth > MAX_DEPTH {
                    return Err(format!("the model nests brackets more than {MAX_DEPTH} deep"));
                }
            }
            ')' => {
                depth -= 1;
                if depth == 0 {
                    let rest = &text[i + 1..];
                    if !rest.trim().is_empty() {
                        return Err("the model has text after its closing ')'".into());
                    }
                    return Ok(());
                }
            }
            _ => {}
        }
    }
    Err("the model's brackets do not balance".into())
}

/// A kernel proof: text with VeriPB's proof header.
pub fn proof(bytes: &[u8]) -> Result<(), String> {
    let text = text(bytes, "proof")?;
    if !text.starts_with(PROOF_HEADER) {
        return Err(format!("the proof does not start with '{PROOF_HEADER}<version>'"));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn models() {
        assert_eq!(model(b"  ( (version 1) (variables (x 0 1)) )\n"), Ok(()));
        assert!(model(b"queens").unwrap_err().contains("start with '('"));
        assert!(model(b"(a (b)").unwrap_err().contains("do not balance"));
        assert!(model(b"(a) (b)").unwrap_err().contains("after its closing"));
        assert!(model(b"(a))").unwrap_err().contains("after its closing"));
        assert!(model(b"(a\0)").unwrap_err().contains("U+0000"));
        assert!(model(b"(a \xff)").unwrap_err().contains("not UTF-8"));
        let deep = "(".repeat(MAX_DEPTH + 1) + &")".repeat(MAX_DEPTH + 1);
        assert!(model(deep.as_bytes()).unwrap_err().contains("deep"));
        let deepest = "(".repeat(MAX_DEPTH) + &")".repeat(MAX_DEPTH);
        assert_eq!(model(deepest.as_bytes()), Ok(()));
    }

    #[test]
    fn proofs() {
        assert_eq!(proof(b"pseudo-Boolean proof version 3.0\nf 1;\n"), Ok(()));
        assert!(proof(b"f 1;\n").unwrap_err().contains("does not start"));
        assert!(proof(b"pseudo-Boolean proof version 3.0\n\x07").unwrap_err().contains("U+0007"));
    }
}
