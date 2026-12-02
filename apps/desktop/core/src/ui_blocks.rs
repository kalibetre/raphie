//! A bot's words while it writes them, cut where its fenced `ui` blocks
//! begin, so a block still being written shows as a placeholder rather than
//! as half-written JSON. The runtime reads the blocks once the reply is
//! complete, and the reply's parts draw them.
//!
//! Mirrors `splitFences` in
//! `packages/runtime/src/domains/ui-blocks/domain/fences.ts`, and the web's
//! `pendingUi` in `domains/conversations/presentation/ui-block.tsx`.

/// One piece of text being written.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum LivePiece {
    Markdown(String),
    /// A `ui` block, complete or not: drawn once the reply is.
    Pending,
}

/// An opening or closing fence: up to three spaces, then three or more ` or ~,
/// and what follows. `None` when `line` is not one.
fn fence(line: &str) -> Option<(char, usize, &str)> {
    let indent = line.len() - line.trim_start_matches(' ').len();
    if indent > 3 {
        return None;
    }
    let rest = &line[indent..];
    let marker = rest.chars().next().filter(|c| *c == '`' || *c == '~')?;
    let length = rest.chars().take_while(|c| *c == marker).count();
    if length < 3 {
        return None;
    }
    Some((marker, length, &rest[length..]))
}

/// `text` in order, with each top-level fenced block whose info string is
/// `ui` as a [`LivePiece::Pending`], following CommonMark's fences: a block
/// inside another fenced block is that block's text, and an unclosed block
/// runs to the end.
pub fn live_pieces(text: &str) -> Vec<LivePiece> {
    let mut pieces = Vec::new();
    let mut markdown: Vec<&str> = Vec::new();
    // The open fence: its marker, its length and whether it is a ui block.
    let mut open: Option<(char, usize, bool)> = None;
    let flush = |markdown: &mut Vec<&str>, pieces: &mut Vec<LivePiece>| {
        if !markdown.is_empty() {
            pieces.push(LivePiece::Markdown(markdown.join("\n")));
            markdown.clear();
        }
    };
    for line in text.split('\n') {
        let found = fence(line);
        match open {
            None => match found {
                // A backtick fence's info string has no backticks.
                Some((marker, length, info)) if !(marker == '`' && info.contains('`')) => {
                    let ui = info.split_whitespace().next() == Some("ui");
                    open = Some((marker, length, ui));
                    if ui {
                        flush(&mut markdown, &mut pieces);
                        pieces.push(LivePiece::Pending);
                    } else {
                        markdown.push(line);
                    }
                }
                _ => markdown.push(line),
            },
            Some((marker, length, ui)) => {
                let closes = found.is_some_and(|(m, l, info)| {
                    m == marker && l >= length && info.trim().is_empty()
                });
                if !ui {
                    markdown.push(line);
                }
                if closes {
                    open = None;
                }
            }
        }
    }
    flush(&mut markdown, &mut pieces);
    pieces
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_ui_block_is_pending_and_the_rest_is_markdown() {
        let pieces = live_pieces("Here.\n\n```ui\n{\"type\": \"sect");
        assert_eq!(
            pieces,
            vec![
                LivePiece::Markdown("Here.\n".to_owned()),
                LivePiece::Pending
            ]
        );
        let closed = live_pieces("A\n~~~ui\n{}\n~~~\nB");
        assert_eq!(
            closed,
            vec![
                LivePiece::Markdown("A".to_owned()),
                LivePiece::Pending,
                LivePiece::Markdown("B".to_owned()),
            ]
        );
    }

    #[test]
    fn a_ui_fence_inside_another_block_is_its_text() {
        let text = "````markdown\n```ui\n{}\n```\n````";
        assert_eq!(
            live_pieces(text),
            vec![LivePiece::Markdown(text.to_owned())]
        );
    }
}
