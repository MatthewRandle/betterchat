use serde::{Deserialize, Serialize};

#[derive(Clone, Deserialize, Serialize)]
pub struct ChatReference {
    pub id: String,
    pub url: String,
    pub title: String,
}

pub fn reference(url: &str, title: &str) -> Result<ChatReference, String> {
    let url = tauri::Url::parse(url).map_err(|_| "Invalid ChatGPT conversation link.")?;
    if url.origin() != tauri::Url::parse("https://chatgpt.com").unwrap().origin()
        || !url.username().is_empty()
        || url.password().is_some()
    {
        return Err("Choose a conversation link from chatgpt.com.".into());
    }
    let parts: Vec<_> = url
        .path()
        .trim_end_matches('/')
        .split('/')
        .filter(|s| !s.is_empty())
        .collect();
    let id = match parts.as_slice() {
        ["c", id] => *id,
        ["g", _, "c", id] => *id,
        _ => return Err("Choose an existing ChatGPT conversation.".into()),
    };
    if id.is_empty()
        || id.len() > 128
        || !id
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || c == b'-' || c == b'_')
    {
        return Err("Invalid ChatGPT conversation identifier.".into());
    }
    let title = title.split_whitespace().collect::<Vec<_>>().join(" ");
    let title: String = title
        .chars()
        .filter(|c| !c.is_control())
        .take(300)
        .collect();
    Ok(ChatReference {
        id: id.into(),
        url: format!("https://chatgpt.com{}", url.path().trim_end_matches('/')),
        title: if title.is_empty() {
            "Untitled chat".into()
        } else {
            title
        },
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn conversation_links_are_validated_and_cleaned() {
        let chat = reference(
            "https://chatgpt.com/c/abc-123?tracking=x#fragment",
            " A   chat \n title ",
        )
        .unwrap();
        assert_eq!(chat.id, "abc-123");
        assert_eq!(chat.url, "https://chatgpt.com/c/abc-123");
        assert_eq!(chat.title, "A chat title");
        assert!(reference("https://chatgpt.com/g/g-custom/c/abc-123", "GPT chat").is_ok());
        for url in [
            "https://attacker.test/c/abc",
            "https://chatgpt.com.attacker.test/c/abc",
            "http://chatgpt.com/c/abc",
            "https://chatgpt.com/",
            "https://chatgpt.com/share/abc",
            "https://chatgpt.com/c/abc/other",
            "https://chatgpt.com/c/%2e%2e",
            "https://user@chatgpt.com/c/abc",
        ] {
            assert!(
                reference(url, "Title").is_err(),
                "Accepted invalid chat URL"
            );
        }
    }
}
