//! Picks the YouTube / YouTube Music upload that best matches a Spotify track.
//!
//! The scoring is deliberately conservative: it prefers official audio uploads
//! ("Topic" channels and YouTube Music songs) whose length matches Spotify, and
//! it penalizes versions the listener did not ask for (live, covers, sped up…)
//! unless the Spotify title itself asks for them.

/// A track as described by Spotify (or any other metadata source).
#[derive(Debug, Clone, Default)]
pub(crate) struct WantedTrack {
    pub title: String,
    pub artists: Vec<String>,
    pub duration_ms: Option<u64>,
}

/// One search result returned by yt-dlp.
#[derive(Debug, Clone, Default, PartialEq)]
pub(crate) struct Candidate {
    pub id: String,
    pub title: String,
    pub channel: String,
    pub duration_secs: Option<f64>,
    /// Result came from the YouTube Music "Songs" shelf.
    pub from_music: bool,
    /// Position in its own result list (0 = first).
    pub rank: usize,
}

/// Words that describe a different version of a song.
const VERSION_WORDS: &[&str] = &[
    "live",
    "cover",
    "karaoke",
    "instrumental",
    "remix",
    "acoustic",
    "sped",
    "speed",
    "slowed",
    "reverb",
    "nightcore",
    "8d",
    "reaction",
    "tutorial",
    "lesson",
    "mashup",
    "bass boosted",
    "boosted",
    "edit",
    "extended",
    "demo",
    "rehearsal",
    "concert",
    "piano version",
    "lyric video",
    "1 hour",
    "10 hours",
    "full album",
];

pub(crate) fn normalize(value: &str) -> String {
    let mut normalized = String::with_capacity(value.len());
    for character in value.chars() {
        let folded = fold_accent(character);
        if folded.is_alphanumeric() {
            for lower in folded.to_lowercase() {
                normalized.push(lower);
            }
        } else if folded == '&' {
            normalized.push_str(" and ");
        } else {
            normalized.push(' ');
        }
    }
    normalized.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn fold_accent(character: char) -> char {
    match character {
        'á' | 'à' | 'â' | 'ã' | 'ä' | 'å' | 'Á' | 'À' | 'Â' | 'Ã' | 'Ä' | 'Å' => 'a',
        'é' | 'è' | 'ê' | 'ë' | 'É' | 'È' | 'Ê' | 'Ë' => 'e',
        'í' | 'ì' | 'î' | 'ï' | 'Í' | 'Ì' | 'Î' | 'Ï' => 'i',
        'ó' | 'ò' | 'ô' | 'õ' | 'ö' | 'Ó' | 'Ò' | 'Ô' | 'Õ' | 'Ö' | 'ø' | 'Ø' => 'o',
        'ú' | 'ù' | 'û' | 'ü' | 'Ú' | 'Ù' | 'Û' | 'Ü' => 'u',
        'ç' | 'Ç' => 'c',
        'ñ' | 'Ñ' => 'n',
        'ß' => 's',
        other => other,
    }
}

fn tokens(value: &str) -> Vec<String> {
    normalize(value)
        .split(' ')
        .filter(|token| !token.is_empty())
        .map(str::to_string)
        .collect()
}

/// Removes decorations such as "(feat. X)", "- Remastered 2011" or
/// "[Official Video]" so titles from both services can be compared.
pub(crate) fn core_title(title: &str) -> String {
    let mut output = String::with_capacity(title.len());
    let mut depth = 0_i32;
    for character in title.chars() {
        match character {
            '(' | '[' | '{' => depth += 1,
            ')' | ']' | '}' => depth = (depth - 1).max(0),
            _ if depth == 0 => output.push(character),
            _ => {}
        }
    }
    let lowered = output.to_lowercase();
    let mut cut = output.len();
    for marker in [
        " - remaster",
        " - live",
        " - radio edit",
        " - single",
        " - from ",
        " - feat",
        " feat.",
        " ft.",
    ] {
        if let Some(index) = lowered.find(marker) {
            if output.is_char_boundary(index) {
                cut = cut.min(index);
            }
        }
    }
    output.truncate(cut);
    let trimmed = output.trim().trim_end_matches(['-', '–', '—']).trim();
    if trimmed.is_empty() {
        title.trim().to_string()
    } else {
        trimmed.to_string()
    }
}

fn contains_phrase(haystack: &str, phrase: &str) -> bool {
    let haystack = format!(" {haystack} ");
    let phrase = format!(" {} ", normalize(phrase));
    haystack.contains(&phrase)
}

/// Fraction of `wanted` tokens that appear in `found` (0.0 to 1.0).
fn coverage(wanted: &[String], found: &[String]) -> f64 {
    if wanted.is_empty() {
        return 0.0;
    }
    let hits = wanted
        .iter()
        .filter(|token| found.iter().any(|candidate| candidate == *token))
        .count();
    hits as f64 / wanted.len() as f64
}

/// Higher is better. Scores below [`MINIMUM_SCORE`] should not be downloaded.
pub(crate) fn score(wanted: &WantedTrack, candidate: &Candidate) -> f64 {
    let wanted_title = tokens(&core_title(&wanted.title));
    let candidate_text = normalize(&format!("{} {}", candidate.title, candidate.channel));
    let candidate_tokens = candidate_text
        .split(' ')
        .map(str::to_string)
        .collect::<Vec<_>>();
    let candidate_title_tokens = tokens(&candidate.title);

    let mut total = 0.0;

    // Title: most of the Spotify words should be in the upload's title.
    let title_coverage = coverage(&wanted_title, &candidate_title_tokens);
    total += title_coverage * 5.0;
    if title_coverage < 0.5 {
        total -= 4.0;
    }

    // Artist: the main artist should be in the title or the channel name.
    if let Some(primary) = wanted.artists.first() {
        let artist_tokens = tokens(primary);
        let artist_coverage = coverage(&artist_tokens, &candidate_tokens);
        total += artist_coverage * 3.0;
        if artist_coverage == 0.0 {
            total -= 1.5;
        }
    }
    let channel = normalize(&candidate.channel);
    if channel.ends_with(" topic") || channel.ends_with("vevo") {
        total += 1.5;
    }
    if candidate.from_music {
        total += 1.5;
    }

    // Unwanted versions, unless Spotify asked for that version.
    let wanted_full = normalize(&wanted.title);
    for word in VERSION_WORDS {
        if contains_phrase(&candidate_text, word) && !contains_phrase(&wanted_full, word) {
            total -= 3.0;
        }
    }

    // Length is the strongest signal that it is the same recording.
    if let (Some(expected_ms), Some(actual)) = (wanted.duration_ms, candidate.duration_secs) {
        let expected = expected_ms as f64 / 1000.0;
        let difference = (expected - actual).abs();
        total += if difference <= 2.5 {
            4.0
        } else if difference <= 6.0 {
            2.5
        } else if difference <= 15.0 {
            0.5
        } else if difference <= 40.0 {
            -2.5
        } else {
            -7.0
        };
    }

    // Small tie-breaker in favor of the search engine's own order.
    total - (candidate.rank as f64) * 0.15
}

pub(crate) const MINIMUM_SCORE: f64 = 3.0;

/// Candidates ordered best first, without duplicates and below-threshold results.
pub(crate) fn rank(wanted: &WantedTrack, candidates: Vec<Candidate>) -> Vec<(f64, Candidate)> {
    let mut scored: Vec<(f64, Candidate)> = Vec::new();
    for candidate in candidates {
        if candidate.id.is_empty() {
            continue;
        }
        let value = score(wanted, &candidate);
        if let Some(existing) = scored
            .iter_mut()
            .find(|(_, other)| other.id == candidate.id)
        {
            if value > existing.0 {
                *existing = (value, candidate);
            }
            continue;
        }
        scored.push((value, candidate));
    }
    scored.retain(|(value, _)| *value >= MINIMUM_SCORE);
    scored.sort_by(|left, right| {
        right
            .0
            .partial_cmp(&left.0)
            .unwrap_or(std::cmp::Ordering::Equal)
    });
    scored
}

/// The search text sent to YouTube for a Spotify track.
pub(crate) fn search_query(wanted: &WantedTrack) -> String {
    let artists = wanted
        .artists
        .iter()
        .take(2)
        .cloned()
        .collect::<Vec<_>>()
        .join(" ");
    let title = core_title(&wanted.title);
    format!("{artists} {title}").trim().to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn wanted(title: &str, artist: &str, seconds: u64) -> WantedTrack {
        WantedTrack {
            title: title.to_string(),
            artists: vec![artist.to_string()],
            duration_ms: Some(seconds * 1000),
        }
    }

    fn candidate(id: &str, title: &str, channel: &str, seconds: f64, rank: usize) -> Candidate {
        Candidate {
            id: id.to_string(),
            title: title.to_string(),
            channel: channel.to_string(),
            duration_secs: Some(seconds),
            from_music: false,
            rank,
        }
    }

    #[test]
    fn prefers_the_official_audio_with_the_same_length() {
        let track = wanted("Blinding Lights", "The Weeknd", 200);
        let ranked = rank(
            &track,
            vec![
                candidate(
                    "live",
                    "The Weeknd - Blinding Lights (Live at the Grammys)",
                    "The Weeknd",
                    260.0,
                    0,
                ),
                candidate(
                    "sped",
                    "Blinding Lights (sped up)",
                    "nightcore fan",
                    160.0,
                    1,
                ),
                candidate("topic", "Blinding Lights", "The Weeknd - Topic", 200.0, 2),
                candidate(
                    "video",
                    "The Weeknd - Blinding Lights (Official Video)",
                    "TheWeekndVEVO",
                    263.0,
                    3,
                ),
            ],
        );
        assert_eq!(ranked.first().map(|(_, c)| c.id.as_str()), Some("topic"));
        assert!(ranked.iter().all(|(_, c)| c.id != "sped"));
    }

    #[test]
    fn keeps_a_live_version_when_spotify_asks_for_it() {
        let track = wanted("Hotel California - Live", "Eagles", 430);
        let ranked = rank(
            &track,
            vec![
                candidate("studio", "Hotel California", "Eagles - Topic", 391.0, 0),
                candidate(
                    "live",
                    "Eagles - Hotel California (Live)",
                    "Eagles",
                    431.0,
                    1,
                ),
            ],
        );
        assert_eq!(ranked.first().map(|(_, c)| c.id.as_str()), Some("live"));
    }

    #[test]
    fn rejects_unrelated_results() {
        let track = wanted("Garota de Ipanema", "Tom Jobim", 180);
        let ranked = rank(
            &track,
            vec![candidate("x", "Funny cat compilation", "Cats", 600.0, 0)],
        );
        assert!(ranked.is_empty());
    }

    #[test]
    fn normalizes_accents_and_decorations() {
        assert_eq!(normalize("Ação & Reação!"), "acao and reacao");
        assert_eq!(core_title("Song (feat. Someone) - Remastered 2011"), "Song");
        assert_eq!(core_title("(Intro)"), "(Intro)");
        assert_eq!(
            search_query(&wanted("Song (feat. X)", "Artist", 1)),
            "Artist Song"
        );
    }
}
