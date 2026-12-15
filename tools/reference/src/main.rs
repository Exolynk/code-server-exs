//! Prints `exs_compiler::highlight` spans of each given file as JSON:
//! `{ "<path>": [[start_byte, end_byte, "Kind"], ...], ... }`.

use std::{env, fs, process::ExitCode};

fn main() -> ExitCode {
    let mut out = serde_json::Map::new();
    for path in env::args().skip(1) {
        let text = match fs::read_to_string(&path) {
            Ok(text) => text,
            Err(err) => {
                eprintln!("{path}: {err}");
                return ExitCode::FAILURE;
            }
        };
        let spans = exs_compiler::highlight(exs_compiler::Source::new(path.clone(), text.as_str()));
        let list = spans
            .iter()
            .map(|span| serde_json::json!([span.start, span.end, format!("{:?}", span.kind)]))
            .collect();
        out.insert(path, serde_json::Value::Array(list));
    }
    println!("{}", serde_json::Value::Object(out));
    ExitCode::SUCCESS
}
