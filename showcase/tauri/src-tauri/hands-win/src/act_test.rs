// Checks for the paths act.rs relies on, through logic.rs helpers:
// typing one character at a time (emoji halves together), hover step, picking one of many matches
// near anchor text, and following the plan's window when it moves, closes or opens another.

use crate::logic::*;

fn strs(a: &[&str]) -> Vec<String> {
    a.iter().map(|s| s.to_string()).collect()
}

fn win(id: i64, pid: u32, title: &str, w: f64, h: f64) -> Win {
    Win { id, pid, app: "App".into(), exe: "app".into(), title: title.into(), r: Rect::new(0.0, 0.0, w, h) }
}

fn ids(v: &[Win]) -> Vec<i64> {
    v.iter().map(|w| w.id).collect()
}

#[test]
fn typing_sends_each_character_down_then_up() {
    assert_eq!(unicode_strokes('a'), vec![(0x61, false), (0x61, true)]);
    assert_eq!(unicode_strokes('中'), vec![(0x4E2D, false), (0x4E2D, true)]);
}

#[test]
fn typing_an_emoji_keeps_its_halves_together() {
    let s = unicode_strokes('\u{1F44B}');
    assert_eq!(s, vec![(0xD83D, false), (0xDC4B, false), (0xD83D, true), (0xDC4B, true)]);
    let units: Vec<u16> = s.iter().filter(|k| !k.1).map(|k| k.0).collect();
    assert_eq!(String::from_utf16(&units).unwrap(), "\u{1F44B}");
}

#[test]
fn a_wait_after_a_hover_ends_once_the_page_reacts() {
    assert_eq!(react_waits(&["hover", "wait", "click_text"]), vec![1]);
    assert_eq!(react_waits(&["hover", "wait", "hover", "wait"]), vec![1, 3]);
    assert!(react_waits(&["wait", "hover"]).is_empty());
}

#[test]
fn a_hover_names_only_the_new_controls() {
    let before = strs(&["Q3 report", "Home"]);
    assert_eq!(revealed(&before, &strs(&["Q3 report", "More options", "Home", "Delete"])), strs(&["More options", "Delete"]));
    assert!(revealed(&before, &strs(&["Home", "Q3 report"])).is_empty());
    assert_eq!(revealed(&strs(&[" Home "]), &strs(&["Home", "  ", "Pin", "Pin "])), strs(&["Pin"]));
    let many: Vec<String> = (1..=20).map(|i| format!("Item {i}")).collect();
    assert_eq!(revealed(&[], &many), many[..8].to_vec());
}

#[test]
fn near_picks_the_match_under_its_text() {
    let replies = [Rect::new(10.0, 40.0, 40.0, 12.0), Rect::new(10.0, 240.0, 40.0, 12.0), Rect::new(10.0, 440.0, 40.0, 12.0)];
    assert_eq!(nearest_after(&Rect::new(0.0, 200.0, 300.0, 20.0), &replies), Some(1));
    assert_eq!(nearest_after(&Rect::new(0.0, 400.0, 300.0, 20.0), &replies), Some(2));
    assert_eq!(nearest_after(&Rect::new(0.0, 600.0, 300.0, 20.0), &replies), Some(2));
    assert_eq!(nearest_after(&Rect::new(0.0, 0.0, 10.0, 10.0), &[]), None);
}

#[test]
fn the_plan_follows_its_window_as_it_moves() {
    let mut moved = win(7, 1, "Doc", 800.0, 600.0);
    moved.r = Rect::new(300.0, 200.0, 800.0, 600.0);
    let all = vec![win(9, 2, "Other", 900.0, 700.0), moved];
    let cur = current_window(&all, &win(7, 1, "Doc", 800.0, 600.0)).unwrap();
    assert_eq!((cur.id, cur.r), (7, Rect::new(300.0, 200.0, 800.0, 600.0)));
}

#[test]
fn a_closed_window_hands_over_to_its_apps_front_window() {
    let all = vec![win(9, 2, "Other", 900.0, 700.0), win(3, 1, "", 40.0, 40.0), win(5, 1, "New doc", 800.0, 600.0)];
    assert_eq!(current_window(&all, &win(7, 1, "Doc", 800.0, 600.0)).map(|w| w.id), Some(5));
    assert!(current_window(&all[..1], &win(7, 1, "Doc", 800.0, 600.0)).is_none());
}

#[test]
fn text_is_looked_for_in_windows_opened_over_the_plans() {
    let pinned = win(7, 1, "Doc", 800.0, 600.0);
    let all = vec![win(1, 1, "Save as", 400.0, 300.0), win(9, 2, "Other", 900.0, 700.0), win(2, 1, "New", 800.0, 600.0), pinned.clone(), win(4, 1, "Older", 800.0, 600.0)];
    assert_eq!(ids(&newer_windows(&all, &pinned)), vec![1, 2]);
    let stacked: Vec<Win> = (10..15).map(|i| win(i, 1, "Dialog", 300.0, 200.0)).chain([pinned.clone()]).collect();
    assert_eq!(ids(&newer_windows(&stacked, &pinned)), vec![10, 11, 12]);
    assert!(newer_windows(&[pinned.clone()], &pinned).is_empty());
}

#[test]
fn risky_blocks_form_submissions_and_commitments() {
    for label in ["Submit", "Submit form", "Place order", "Complete order", "Confirm order", "Confirm payment", "Confirm purchase", "Sign document", "E-sign"] {
        assert!(risky(label), "expected '{label}' to be guarded as risky");
    }
    for safe in ["Next", "Save draft", "Cancel", "Search", "First name", "Email address"] {
        assert!(!risky(safe), "expected '{safe}' to remain allowed");
    }
}

#[test]
fn single_monitor_150_percent_dpi_round_trips() {
    let mons = [MonitorSpec { left: 0, top: 0, right: 1920, bottom: 1080, scale: 1.5, primary: true }];
    let pt = px_rect_to_pt_multi(&mons, 300, 150, 900, 450);
    assert_eq!(pt, Rect::new(200.0, 100.0, 400.0, 200.0));
    assert_eq!(pt_to_px_multi(&mons, 200.0, 100.0), (300, 150));
    assert_eq!(rect_to_px_multi(&mons, pt), (300, 150, 900, 450));
}

#[test]
fn mixed_dpi_dual_monitor_never_collides_and_round_trips() {
    // Primary: 100% at [0,0..1920,1080]; Secondary: 150% to the right at [1920,0..4800,1620]
    let mons = [
        MonitorSpec { left: 0, top: 0, right: 1920, bottom: 1080, scale: 1.0, primary: true },
        MonitorSpec { left: 1920, top: 0, right: 4800, bottom: 1620, scale: 1.5, primary: false },
    ];
    let p_logical = mons[0].logical_rect(1.0);
    let s_logical = mons[1].logical_rect(1.0);
    assert!(s_logical.x >= p_logical.max_x(), "secondary monitor must not overlap primary in logical space");

    // Window inside secondary monitor at physical (2220, 300) -> (2820, 600)
    let pt = px_rect_to_pt_multi(&mons, 2220, 300, 2820, 600);
    assert_eq!(pt, Rect::new(2120.0, 200.0, 400.0, 200.0));
    assert_eq!(pt_to_px_multi(&mons, 2120.0, 200.0), (2220, 300));
    assert_eq!(rect_to_px_multi(&mons, pt), (2220, 300, 2820, 600));

    // Negative offset monitor to the left of primary (125% scale)
    let left_mons = [
        MonitorSpec { left: -1600, top: 0, right: 0, bottom: 1000, scale: 1.25, primary: false },
        MonitorSpec { left: 0, top: 0, right: 1920, bottom: 1080, scale: 1.0, primary: true },
    ];
    let lpt = px_rect_to_pt_multi(&left_mons, -1350, 250, -850, 500);
    assert_eq!(pt_to_px_multi(&left_mons, lpt.x, lpt.y), (-1350, 250));
}

#[test]
fn stale_control_id_reresolves_after_combobox_expansion() {
    let initial = vec![
        ("text field".into(), "Full name".into()),
        ("combo box".into(), "Country".into()),
        ("button".into(), "Open".into()),
        ("checkbox".into(), "Accept updates".into()),
        ("radio".into(), "Standard plan".into()),
        ("button".into(), "Save draft".into()),
    ];
    // ComboBox opened and inserted 3 ListItem rows before "Accept updates".
    let after = vec![
        ("text field".into(), "Full name".into()),
        ("combo box".into(), "Country".into()),
        ("list item".into(), "India".into()),
        ("list item".into(), "United States".into()),
        ("list item".into(), "Germany".into()),
        ("checkbox".into(), "Accept updates".into()),
        ("radio".into(), "Standard plan".into()),
        ("button".into(), "Save draft".into()),
    ];
    // Original id=4 ("Accept updates") must resolve to index 5, NOT index 3 ("United States").
    assert_eq!(resolve_shifted_control(&initial, &after, 4), Some(5));
    assert_eq!(resolve_shifted_control(&initial, &after, 5), Some(6));
    assert_eq!(resolve_shifted_control(&initial, &after, 6), Some(7));
    // Unshifted controls still hit directly.
    assert_eq!(resolve_shifted_control(&initial, &after, 1), Some(0));
}
