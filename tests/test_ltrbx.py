"""Unit and integration tests for the rating curve (eggs/ltrbx)."""

from __future__ import annotations

import sys
from pathlib import Path

from lxml import html

APP_ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(APP_ROOT))

import server as ltrbx_server  # noqa: E402 - app directory is added to sys.path above
import storage as ltrbx_storage  # noqa: E402 - app directory is added to sys.path above
from letterboxd import (  # noqa: E402 - app directory is added to sys.path above
    DEFAULT_BIAS,
    DEFAULT_MEAN,
    DEFAULT_STD_DEV,
    STAR_BUCKETS,
    allocate_bucket_counts,
    compute_bucket_probabilities,
    compute_normal_curve_assignments,
    export_normal_curve_csv,
    format_stars,
    normalize_username,
    parse_films_page_html,
    parse_letterboxd_csv,
    slugify_title,
    sort_films_by_rating,
)


def test_standard_curve_is_default_without_overwriting_saved_spread(monkeypatch) -> None:
    profile = {"username": "viewer", "films": []}
    assert DEFAULT_STD_DEV == 1.0
    assert (DEFAULT_MEAN, DEFAULT_BIAS) == (2.75, 0.0)
    assert compute_bucket_probabilities() == compute_bucket_probabilities(
        mean=2.75, bias=0, std_dev=1.0
    )
    assert allocate_bucket_counts(100) == allocate_bucket_counts(100, std_dev=1.0)
    assert compute_normal_curve_assignments([])["parameters"]["std_dev"] == 1.0
    payload = ltrbx_server.build_session_payload(profile)
    assert payload["settings"]["std_dev"] == 1.0
    assert payload["settings"]["mean"] == 2.75
    assert payload["settings"]["bias"] == 0
    assert "normal_curve" in payload
    assert "bell_curve" not in payload
    assert "normal_count" in payload["normal_curve"]["buckets"][0]

    saved: list[dict] = []
    existing = None
    monkeypatch.setattr(ltrbx_server, "load_user_session", lambda username: existing)
    monkeypatch.setattr(ltrbx_server, "fetch_user_watched_films", lambda **kwargs: profile)
    monkeypatch.setattr(ltrbx_server, "save_user_session", lambda username, data: saved.append(data))

    fresh, status = ltrbx_server.process_lookup_sync({"username": "viewer"})
    assert status == 200
    assert fresh["session"]["settings"]["std_dev"] == 1.0

    existing = ltrbx_server.build_session_payload(profile, mean=3.0, bias=1.2, std_dev=1.3)
    refreshed, status = ltrbx_server.process_lookup_sync(
        {"username": "viewer", "force_refresh": True}
    )
    assert status == 200
    assert refreshed["session"]["settings"]["std_dev"] == 1.3
    assert refreshed["session"]["settings"]["mean"] == 3.0
    assert refreshed["session"]["settings"]["bias"] == 1.2
    assert saved[-1]["settings"]["std_dev"] == 1.3

    refreshed, status = ltrbx_server.process_lookup_sync(
        {"username": "viewer", "force_refresh": True, "mean": 3.2, "bias": 2.3, "std_dev": 0.85}
    )
    assert status == 200
    assert refreshed["session"]["settings"]["mean"] == 3.2
    assert refreshed["session"]["settings"]["bias"] == 2.3
    assert refreshed["session"]["settings"]["std_dev"] == 0.85

    updated, status = ltrbx_server.process_save_order({"username": "viewer"})
    assert status == 200
    assert updated["session"]["settings"]["std_dev"] == 1.3
    assert updated["session"]["settings"]["bias"] == 1.2

    existing["settings"].pop("std_dev")
    updated, status = ltrbx_server.process_save_order({"username": "viewer"})
    assert status == 200
    assert updated["session"]["settings"]["std_dev"] == 1.0


def test_async_resync_uses_requested_bias(monkeypatch) -> None:
    profile = {"username": "viewer", "films": [{"slug": "film-1", "original_rating": 4.0}]}
    saved = ltrbx_server.build_session_payload(profile, bias=0)
    writes = []
    monkeypatch.delenv("VERCEL", raising=False)
    monkeypatch.setattr(ltrbx_server, "load_user_session", lambda username: saved)
    monkeypatch.setattr(ltrbx_server, "fetch_user_watched_films", lambda **kwargs: profile)
    monkeypatch.setattr(ltrbx_server, "save_user_session", lambda username, data: writes.append(data))

    class InlineThread:
        def __init__(self, *, target, daemon):
            self.target = target

        def start(self):
            self.target()

    class Handler:
        def get_json_body(self):
            return {"username": "viewer", "force_refresh": True, "bias": 2.4}

        def write_json(self, data, status=200):
            self.response = data
            self.status = status

    monkeypatch.setattr(ltrbx_server.threading, "Thread", InlineThread)
    handler = Handler()
    ltrbx_server.LookupHandler.post(handler)
    job_id = handler.response["job_id"]
    try:
        result = ltrbx_server.JOBS[job_id]
        assert result["status"] == "completed"
        assert result["session"]["settings"]["bias"] == 2.4
        assert writes == [result["session"]]
    finally:
        del ltrbx_server.JOBS[job_id]


def test_old_profile_format_is_replaced_on_next_lookup(monkeypatch, caplog) -> None:
    legacy = {"username": "viewer", "raw_films": [{"slug": "old"}], "bell_curve": {}}
    monkeypatch.setattr(ltrbx_storage, "_get_kv_config", lambda: None)
    monkeypatch.setattr(ltrbx_storage, "_is_blob_configured", lambda: False)
    monkeypatch.setattr(ltrbx_storage, "_disk_load_session", lambda username: legacy)
    assert ltrbx_storage.load_user_session("viewer") is None
    assert "must be re-synced" in caplog.text

    legacy["normal_curve"] = {"films": []}
    assert ltrbx_storage.load_user_session("viewer") is legacy


def test_old_saved_curve_uses_normal_defaults_without_losing_order(monkeypatch) -> None:
    profile = {
        "username": "viewer",
        "films": [
            {"slug": f"film-{i}", "original_rating": 3.0}
            for i in range(40)
        ],
    }
    saved_session = ltrbx_server.build_session_payload(profile, mean=3.1, bias=1.2, std_dev=1.3)
    saved_session["settings"]["alpha"] = 5.0
    saved_session["settings"]["beta"] = 2.0
    saved_session["settings"].pop("bias")
    saved_order = [film["slug"] for film in saved_session["normal_curve"]["films"]]
    writes = []
    monkeypatch.setattr(ltrbx_storage, "_get_kv_config", lambda: None)
    monkeypatch.setattr(ltrbx_storage, "_is_blob_configured", lambda: False)
    monkeypatch.setattr(ltrbx_storage, "_disk_load_session", lambda username: saved_session)
    monkeypatch.setattr(ltrbx_storage, "save_user_session", lambda username, data: writes.append(data))

    result = ltrbx_storage.load_user_session("viewer")
    assert result["settings"]["std_dev"] == DEFAULT_STD_DEV
    assert result["settings"]["mean"] == DEFAULT_MEAN
    assert result["settings"]["bias"] == DEFAULT_BIAS
    assert "alpha" not in result["settings"] and "beta" not in result["settings"]
    assert [film["slug"] for film in result["normal_curve"]["films"]] == saved_order
    assert result["normal_curve"]["buckets"][0]["probability_pct"] == round(
        compute_bucket_probabilities()[0.5] * 100, 2
    )
    assert writes == [result]
    ltrbx_storage.load_user_session("viewer")
    assert len(writes) == 1


def test_empty_old_profile_resets_to_normal_defaults(monkeypatch) -> None:
    saved_session = ltrbx_server.build_session_payload({"username": "viewer", "films": []})
    saved_session["settings"] = {"mean": 3.4, "std_dev": 1.5}
    saved_session["normal_curve"]["buckets"] = []
    writes = []
    monkeypatch.setattr(ltrbx_storage, "_get_kv_config", lambda: None)
    monkeypatch.setattr(ltrbx_storage, "_is_blob_configured", lambda: False)
    monkeypatch.setattr(ltrbx_storage, "_disk_load_session", lambda username: saved_session)
    monkeypatch.setattr(ltrbx_storage, "save_user_session", lambda username, data: writes.append(data))

    loaded = ltrbx_storage.load_user_session("viewer")
    assert loaded["settings"]["mean"] == 2.75
    assert loaded["settings"]["bias"] == 0
    assert loaded["settings"]["std_dev"] == 1.0
    assert len(loaded["normal_curve"]["buckets"]) == 10
    assert writes == [loaded]


def test_saved_bias_above_new_max_is_capped(monkeypatch) -> None:
    profile = {"username": "viewer", "films": [{"slug": "film-1", "original_rating": 3.0}]}
    saved = ltrbx_server.build_session_payload(profile)
    saved["settings"]["bias"] = 4.0
    saved_order = [film["slug"] for film in saved["normal_curve"]["films"]]
    writes = []
    monkeypatch.setattr(ltrbx_storage, "_get_kv_config", lambda: None)
    monkeypatch.setattr(ltrbx_storage, "_is_blob_configured", lambda: False)
    monkeypatch.setattr(ltrbx_storage, "_disk_load_session", lambda username: saved)
    monkeypatch.setattr(ltrbx_storage, "save_user_session", lambda username, data: writes.append(data))

    loaded = ltrbx_storage.load_user_session("viewer")
    assert loaded["settings"]["bias"] == 3.0
    assert loaded["normal_curve"]["parameters"]["bias"] == 3.0
    assert [film["slug"] for film in loaded["normal_curve"]["films"]] == saved_order
    assert writes == [loaded]


def test_preference_settings_are_saved_and_bad_settings_are_rejected(monkeypatch) -> None:
    profile = {"username": "viewer", "films": [{"slug": f"film-{i}", "original_rating": 3.0}
                                               for i in range(100)]}
    saved = ltrbx_server.build_session_payload(profile)
    writes = []
    monkeypatch.setattr(ltrbx_server, "load_user_session", lambda username: saved)
    monkeypatch.setattr(ltrbx_server, "save_user_session", lambda username, data: writes.append(data))

    response, status = ltrbx_server.process_save_order(
        {"username": "viewer", "mean": 2.75, "bias": 1.2, "std_dev": 0.8}
    )
    assert status == 200
    updated = response["session"]
    assert updated["settings"]["mean"] == 2.75
    assert updated["settings"]["bias"] == 1.2
    assert updated["settings"]["std_dev"] == 0.8
    assert updated["normal_curve"]["parameters"] == {
        "mean": 2.75, "bias": 1.2, "std_dev": 0.8
    }
    assert updated["normal_curve"]["stats"]["mean_normal"] > 2.75
    assert writes == [updated]
    for invalid in ({"bias": -1}, {"bias": 3.1}, {"bias": "oops"}, {"std_dev": 2.0}, {"mean": float("nan")}):
        error, status = ltrbx_server.process_save_order({"username": "viewer", **invalid})
        assert status == 400
        assert "Invalid curve settings" in error["error"]
    assert writes == [updated]


def test_homepage_prompts_for_profile_before_showing_movie_form() -> None:
    page = html.fromstring(
        (APP_ROOT / "static" / "index.html").read_text()
    )

    assert page.xpath("//title/text()") == ["Letterboxd Rating Curve"]
    assert page.xpath("//h1[@class='brand-title']/text()") == ["Letterboxd Rating Curve"]
    for name in ("application-name", "apple-mobile-web-app-title"):
        assert page.xpath(f"//meta[@name='{name}']/@content") == ["Letterboxd Rating Curve"]
    for prop in ("og:title", "og:site_name"):
        assert page.xpath(f"//meta[@property='{prop}']/@content") == ["Letterboxd Rating Curve"]
    styles = (APP_ROOT / "static" / "styles.css").read_text()
    brand_rule = styles.split(".brand-title {", 1)[1].split("}", 1)[0]
    assert "text-transform: uppercase;" in brand_rule
    assert "Bell Curve" not in page.text_content()
    assert "Calibrate your Letterboxd ratings onto a normal distribution" not in page.text_content()
    assert "Summary:" not in page.text_content()
    prompt = page.get_element_by_id("addMovieEmptyState")
    assert "hidden" not in prompt.classes
    assert "Enter your Letterboxd username above" in prompt.text_content()
    assert "hidden" in page.get_element_by_id("addMovieEntryCard").classes
    assert not page.xpath("//*[@id='profileHealthBanner']")


def test_homepage_places_saved_profiles_by_lookup_and_unrated_checkbox() -> None:
    page = html.fromstring(
        (APP_ROOT / "static" / "index.html").read_text()
    )

    assert page.xpath("//div[@class='topbar-right']/div[@id='savedSessionsBar']")
    assert page.xpath("//div[@class='status-strip']/div[@id='activeProfileBadge']")
    assert not page.xpath("//*[@id='unratedDialog']")
    desktop = page.get_element_by_id("desktopUnratedOption")
    mobile = page.get_element_by_id("mobileUnratedOption")
    assert desktop.xpath(".//input[@id='desktopIncludeUnrated' and @type='checkbox']")
    assert mobile.xpath(".//input[@id='mobileIncludeUnrated' and @type='checkbox']")
    assert desktop.getparent().get("class") == "status-strip"
    assert mobile.getparent().get("id") == "lookupForm"


def test_mobile_profile_controls_collapse_after_load_without_removing_lookup() -> None:
    static = APP_ROOT / "static"
    page = html.fromstring((static / "index.html").read_text())
    button = page.get_element_by_id("mobileProfileBtn")
    assert button.get("aria-controls") == "mobileProfilePanel"
    assert button.get("aria-expanded") == "false"
    assert page.xpath("//*[@id='appModeSwitcher']//*[@data-appmode='full' and @data-mobile-label='Full List']")
    assert page.get_element_by_id("lookupBtn").get("data-mobile-label") == "Load"
    assert page.get_element_by_id("mobileProfilePanel").xpath(".//*[@id='lookupForm']")
    assert page.get_element_by_id("mobileProfilePanel").xpath(".//*[@id='savedSessionsBar']")
    for mode in ("list", "battle", "tournament"):
        assert page.xpath(f"//*[@data-sortmode='{mode}' and @data-mobile-label]")
    styles = (static / "styles.css").read_text()
    assert "body.has-profile:not(.mobile-profile-open) .topbar-right" in styles
    assert ".status-strip {\n    display: none;" in styles
    assert "#appModeSwitcher {\n    grid-column: 3;\n    grid-row: 1;" in styles
    assert ".mobile-profile-btn {\n    grid-column: 2;\n    grid-row: 1;\n    justify-self: center;" in styles
    assert "#mobileProfileName {\n    min-width: 0;\n    overflow-wrap: anywhere;" in styles
    assert "text-overflow: ellipsis;" not in styles.split("#mobileProfileName {", 1)[1].split("}", 1)[0]
    assert ".topbar-right .saved-label,\n  .input-prefix {\n    display: none;" in styles
    assert "position: static;" in styles


def test_tablet_header_places_mode_right_and_lookup_before_saved_profiles() -> None:
    styles = (
        APP_ROOT / "static" / "styles.css"
    ).read_text()
    tablet = styles.split("@media (min-width: 641px) and (max-width: 1240px) {", 1)[1].split(
        "/* Portrait Mobile Mode", 1
    )[0]
    assert "#appModeSwitcher {\n    grid-column: 2;\n    justify-self: end;" in tablet
    assert ".topbar-right {\n    grid-column: 1 / -1;\n    justify-content: flex-start;" in tablet
    assert ".topbar-right .lookup-form {\n    order: 0;" in tablet
    assert ".topbar-right .saved-sessions {\n    order: 1;" in tablet


def test_unmatched_distribution_has_setup_page_and_full_list_action() -> None:
    page = html.fromstring(
        (APP_ROOT / "static" / "index.html").read_text()
    )
    setup = page.get_element_by_id("profileSetupPage")
    assert "hidden" in setup.classes
    assert "card" not in setup.classes
    styles = (APP_ROOT / "static" / "styles.css").read_text()
    setup_rule = styles.split(".profile-setup {", 1)[1].split("}", 1)[0]
    for declaration in ("background: transparent;", "border: 0;", "box-shadow: none;"):
        assert declaration in setup_rule
    assert "padding: 24px 0 32px;" in setup_rule
    assert ".profile-setup #profileSetupSummary:empty {\n  display: none;" in styles
    paragraph_rule = styles.split(".profile-setup p {", 1)[1].split("}", 1)[0]
    assert "max-width:" not in paragraph_rule
    assert "line-height: 1.7;" in paragraph_rule
    assert ".profile-setup .btn {\n    width: 100%;" in styles
    chart_rule = styles.split(".profile-setup-chart {", 1)[1].split("}", 1)[0]
    assert "border-top:" not in chart_rule
    assert "padding-top:" not in chart_rule
    mobile_setup = styles.split("@media (max-width: 640px) {", 1)[1].split(
        "  .saved-sessions {", 1
    )[0]
    assert ".profile-setup {\n    display: flex;\n    flex-direction: column;" in mobile_setup
    assert "font-size: 1.45rem;" in mobile_setup
    assert "font-size: 0.82rem;" in mobile_setup
    assert "order:" not in mobile_setup.split("  .profile-setup-chart {", 1)[1].split("}", 1)[0]
    assert setup.xpath(".//*[@id='profileSetupChart']")
    assert "Start ranking movies" in setup.get_element_by_id(
        "profileSetupOpenFullBtn"
    ).text_content()
    continue_button = setup.get_element_by_id("profileSetupContinueBtn")
    resync_button = setup.get_element_by_id("profileSetupResyncBtn")
    assert "btn-secondary" in resync_button.classes
    assert "Re-sync and check again" in resync_button.text_content()
    assert "btn-ghost" in continue_button.classes
    assert "Skip for now and add a movie" in continue_button.text_content()
    actions = setup.xpath(".//div[contains(@class, 'profile-setup-actions')]")[0]
    chart = setup.xpath("./div[contains(@class, 'profile-setup-chart')]")[0]
    assert chart.getparent().index(chart) < setup.index(actions)
    assert [button.get("id") for button in actions.xpath("./button")] == [
        "profileSetupOpenFullBtn", "profileSetupResyncBtn", "profileSetupContinueBtn"
    ]
    assert "Update your stars there, then re-sync here" in setup.text_content()


def test_homepage_does_not_load_or_use_serif_fonts() -> None:
    static = APP_ROOT / "static"
    assert "Newsreader" not in (static / "index.html").read_text()
    styles = (static / "styles.css").read_text()
    assert "--font-serif" not in styles
    assert "font-style: italic" not in styles


def test_comparison_table_has_search_and_changed_toggle_without_delta_dropdown() -> None:
    page = html.fromstring(
        (APP_ROOT / "static" / "index.html").read_text()
    )

    assert page.get_element_by_id("step3SearchInput") is not None
    assert page.get_element_by_id("step3OnlyChangedToggle") is not None
    assert not page.xpath("//*[@id='step3DeltaFilter']")
    headers = page.xpath("//*[@id='normalTableContainer']//thead/tr/th")
    assert len(headers) == 8
    assert all(header.text_content().strip() != "Rank Change" for header in headers)


def test_normal_curve_page_uses_unboxed_chart_controls_and_table() -> None:
    page = html.fromstring((APP_ROOT / "static" / "index.html").read_text())
    panel = page.get_element_by_id("step3Panel")
    assert not panel.xpath(".//*[contains(concat(' ', normalize-space(@class), ' '), ' card ')]")
    chart = panel.get_element_by_id("normalCurveChart")
    chart_card = chart.getparent()
    settings = panel.get_element_by_id("curveSettingsTitle").getparent()
    explanation = panel.get_element_by_id("curveExplanationTitle").getparent()
    table = panel.get_element_by_id("bucketAllocationTable")
    layout = chart_card.getparent()
    assert chart_card.get("class") == "chart-card"
    assert chart_card.index(chart) < chart_card.index(settings)
    assert settings.getparent() is chart_card
    assert table.getparent().getparent() is layout
    assert layout.index(chart_card) < layout.index(table.getparent())
    assert explanation.getparent() is table.getparent()
    assert table.getparent().index(table) < table.getparent().index(explanation)
    equation = settings.xpath("./*[@class='curve-equation']")[0]
    assert "w(r)" in equation.text_content()
    assert "P(r)" in equation.text_content()
    assert "μ" in equation.text_content()
    assert "σ" in equation.text_content()
    assert "k" in equation.text_content()
    assert equation.get("role") == "img"
    reset_button = panel.get_element_by_id("standardCurveParamsBtn")
    assert settings.index(reset_button) < settings.index(equation)
    assert "preference-weighted normal distribution" in explanation.text_content()
    assert "Center (μ)" in explanation.text_content()
    assert "Spread (σ)" in explanation.text_content()
    assert "Good-movie bias (k)" in explanation.text_content()
    assert "skews the curve above the center (μ)" in explanation.text_content()
    assert "more likely to watch movies of higher rating" in explanation.text_content()
    assert "shares add up to 100%" not in explanation.text_content()
    assert "mean and skew" not in explanation.text_content()
    assert not explanation.xpath(".//code")
    assert not panel.xpath(".//*[@id='resetCurveParamsBtn']")
    assert reset_button.text_content().strip() == "Reset to Normal Curve"
    assert panel.get_element_by_id("meanSlider").get("value") == "2.75"
    assert panel.get_element_by_id("biasSlider").get("value") == "0"
    assert panel.get_element_by_id("biasSlider").get("max") == "3"
    assert panel.get_element_by_id("stdSlider").get("value") == "1.00"
    assert panel.get_element_by_id("stdValueDisplay").text_content() == "1.00★"
    assert panel.xpath(".//*[@id='normalTableContainer']//table[contains(@class, 'comparison-table')]")
    headers = panel.xpath(".//*[@id='normalTableContainer']//thead//th")
    assert ["".join(header.itertext()) for header in headers] == [
        "Final Rank", "Percentile", "Movie", "Original Rating",
        "Target Rating", "Rating Delta (Δ)", "Continuous Score", "Actions",
    ]

    styles = (APP_ROOT / "static" / "styles.css").read_text()
    kpi_style = styles.split(".kpi-pill {", 1)[1].split("}", 1)[0]
    filter_style = styles.split(".changed-only-toggle {", 1)[1].split("}", 1)[0]
    for style in (kpi_style, filter_style):
        assert "background:" not in style
        assert "border:" not in style
    assert "grid-template-columns: repeat(3, minmax(0, 1fr));" in styles.split(
        ".curve-settings-grid {", 1
    )[1].split("}", 1)[0]
    explanation_style = styles.split(".curve-explanation {", 1)[1].split("}", 1)[0]
    assert "border-top:" not in explanation_style
    assert "padding-top:" not in explanation_style
    assert "max-height: 210px;" not in styles.split(
        ".bucket-AllocationTableWrap {", 1
    )[1].split("}", 1)[0]
    compact_lookup = styles.split("@media (max-width: 1240px) {", 1)[1].split(
        "@media (max-width: 960px) {", 1
    )[0]
    assert "lookupBtn::before" in compact_lookup
    assert "lookupBtn .lookup-desktop-label" in compact_lookup
    assert 'lookupBtn[data-mobile-label="Resync"]::before' in compact_lookup
    assert "background: currentColor;" in compact_lookup
    assert "mask: var(--lookup-icon) center / contain no-repeat;" in compact_lookup
    assert "justify-content: center;" in compact_lookup
    assert "line-height: 1;" in compact_lookup
    assert ".curve-settings-grid {\n    grid-template-columns: 1fr;" in styles.split(
        "@media (max-width: 640px) {", 1
    )[1]
    mobile_styles = styles.split("@media (max-width: 640px) {", 1)[1].split("  body {", 1)[0]
    assert "max-width: 260px;" not in mobile_styles
    assert "margin-top: 4px;" in mobile_styles
    assert "font-size: 0.75rem;" in mobile_styles
    assert "height: 24px;" in mobile_styles
    for selector in (
        ".curve-equation",
        ".bucket-AllocationTableWrap > .curve-section-title",
        ".bucket-AllocationTableWrap > .mini-table",
    ):
        assert selector in mobile_styles
    assert "display: none;" in mobile_styles
    mobile_table_styles = styles.split("@media (max-width: 640px) {", 1)[1]
    assert ":nth-child(2), :nth-child(6), :nth-child(7), :nth-child(8)" in mobile_table_styles
    assert ".comparison-desktop-label" in mobile_table_styles
    assert "table-layout: fixed;" in mobile_table_styles
    assert "td[colspan=\"8\"]" in mobile_table_styles
    assert "comparison-mobile-actions" in mobile_table_styles


def test_drag_indicator_uses_dark_theme_colors() -> None:
    styles = (APP_ROOT / "static" / "styles.css").read_text()
    ghost_style = styles.split(".drag-floating-ghost {", 1)[1].split("}", 1)[0]
    assert "background: var(--bg-elevated);" in ghost_style
    assert "border: 1px solid var(--border-strong);" in ghost_style
    assert "color: var(--text-primary);" in ghost_style
    assert "background: var(--text-primary);" not in ghost_style


def test_full_list_has_third_tournament_sort_mode() -> None:
    page = html.fromstring(
        (APP_ROOT / "static" / "index.html").read_text()
    )

    tabs = page.xpath("//*[@data-sortmode]")
    assert [tab.get("data-sortmode") for tab in tabs] == ["list", "tournament", "battle"]
    tournament_tab = page.xpath("//*[@data-sortmode='tournament']")[0]
    assert "🏆 Full Tournament (A vs B)" in tournament_tab.text_content().strip()
    single_tab = page.xpath("//*[@data-sortmode='battle']")[0]
    assert "🎯 Single Movie Rate (A vs B)" in single_tab.text_content().strip()
    assert single_tab.get("data-mobile-label") == "🎯 Single Movie"
    assert page.get_element_by_id("tournamentSortSubpanel") is not None
    assert page.get_element_by_id("tournamentApplyBtn") is not None
    assert page.get_element_by_id("tournamentStatusHeading") is not None
    assert page.get_element_by_id("tournamentStatusText") is not None
    assert not page.xpath("//*[@id='tournamentRemainingCount']")
    assert not page.xpath("//*[@id='tournamentCurrentQueue' or @id='tournamentFutureRounds']")
    assert page.get_element_by_id("tournamentBackBtn") is not None
    notice = page.get_element_by_id("tournamentNotice")
    assert notice.getparent().get("id") == "tournamentSortSubpanel"
    assert notice.get("role") == "alert"
    for button_id in ("tournamentBackBtn", "tournamentStartBtn", "tournamentCancelBtn"):
        assert "btn-sm" in page.get_element_by_id(button_id).classes
    preview = page.get_element_by_id("tournamentOrderPreview")
    assert preview.xpath(".//ol[@id='tournamentOrderPreviewList']")
    styles = (APP_ROOT / "static" / "styles.css").read_text()
    assert "#tournamentSortSubpanel .battle-controls-top {" not in styles
    assert "#tournamentStatus {\n  flex: 1 1 280px;\n  display: flex;" in styles
    assert ".tournament-actions .btn {" not in styles


def test_film_count_and_reset_order_belong_to_list_sorter_toolbar() -> None:
    page = html.fromstring((APP_ROOT / "static" / "index.html").read_text())
    actions = page.get_element_by_id("step2WorkspaceActions")
    form = actions.get_element_by_id("goToMovieForm")
    assert form.get("role") == "search"
    assert form.get_element_by_id("goToMovieInput").get("type") == "search"
    assert form.get_element_by_id("goToMovieInput").get("aria-label") == "Go to movie"
    assert form.get_element_by_id("goToMovieInput").get("aria-controls") == "goToMovieSuggestions"
    assert form.get_element_by_id("goToMovieSuggestions").get("class") == "go-to-movie-suggestions hidden"
    assert form.xpath("./button[@type='submit']")
    assert actions.xpath(".//*[@id='step2SummaryMeta']")
    assert actions.xpath(".//button[@id='resetOrderBtn']")


def test_save_status_describes_server_order_without_checkmark() -> None:
    page = html.fromstring((APP_ROOT / "static" / "index.html").read_text())
    assert page.get_element_by_id("saveStatusIndicator").text_content() == (
        "Saved Ordered List on Server"
    )


def test_add_movie_result_offers_redo() -> None:
    page = html.fromstring((APP_ROOT / "static" / "index.html").read_text())
    actions = page.get_element_by_id("addMovieResultCard").xpath(
        ".//div[contains(@class, 'add-result-actions')]"
    )[0]
    redo = actions.get_element_by_id("redoAddMovieBtn")
    assert "Redo This Movie" in redo.text_content()


def test_binary_sort_bar_only_shows_remaining_comparisons() -> None:
    page = html.fromstring(
        (APP_ROOT / "static" / "index.html").read_text()
    )
    stats = page.xpath("//*[@id='battleSortSubpanel']//div[contains(@class, 'battle-stats')]")[0]
    assert stats.xpath(".//*[@id='binaryEstRemaining']")
    assert not stats.xpath(".//*[@id='binaryStepBadge' or @id='binaryRangeBadge']")
    assert stats.xpath(".//*[@id='binaryRestartBtn']")
    assert stats.xpath(".//*[@id='binaryBackBtn']")


def test_add_movie_battle_has_one_row_of_remaining_and_navigation_controls() -> None:
    page = html.fromstring(
        (APP_ROOT / "static" / "index.html").read_text()
    )
    controls = page.xpath("//*[@id='addMovieBattleCard']/div[contains(@class, 'battle-controls-top')]")[0]
    assert len(controls.xpath("./div[contains(@class, 'battle-stats')]")) == 1
    assert controls.xpath(".//*[@id='addBinaryEstRemaining']")
    assert controls.xpath(".//*[@id='addBinaryUndoBtn']")
    assert controls.xpath(".//*[@id='addBinaryRestartBtn']")
    assert controls.xpath(".//h3[@id='addBattlePromptTitle']")
    assert not page.xpath(
        "//*[@id='addMovieBattleCard']/h3[@id='addBattlePromptTitle']"
    )
    assert controls.getparent().xpath(
        "./div[contains(@class, 'progress-track')]"
    )
    assert not controls.xpath(".//*[@id='addBinaryStepBadge' or @id='addBinaryRangeBadge']")
    styles = (APP_ROOT / "static" / "styles.css").read_text()
    add_controls = styles.split("#addMovieBattleCard .battle-stats {", 1)[1].split("}", 1)[0]
    assert "grid-template-columns: minmax(0, 1fr) auto minmax(0, 1fr);" in add_controls
    assert "#addMovieBattleCard .battle-prompt {\n  margin: 0;" in styles


def test_comparison_cards_hide_movie_ratings() -> None:
    page = html.fromstring(
        (APP_ROOT / "static" / "index.html").read_text()
    )
    for section in ("addMovieBattleCard", "battleSortSubpanel", "tournamentSortSubpanel"):
        cards = page.xpath(f"//*[@id='{section}']//button[contains(@class, 'battle-contender')]")
        assert len(cards) == 2
        assert all(not card.xpath(".//*[contains(@class, 'contender-stars')]") for card in cards)
    assert page.get_element_by_id("addMovieResultCard") is not None


def test_mobile_comparison_posters_grow_without_breaking_two_column_layout() -> None:
    page = html.fromstring(
        (APP_ROOT / "static" / "index.html").read_text()
    )
    for mode in ("addMovieBattleCard", "battleSortSubpanel", "tournamentSortSubpanel"):
        assert len(page.xpath(
            f"//*[@id='{mode}']//button[contains(@class, 'battle-contender')]"
            "/*[contains(@class, 'contender-poster-wrap')]"
        )) == 2
    styles = (APP_ROOT / "static" / "styles.css").read_text()
    battle_card = styles.split(".card.battle-card {", 1)[1].split("}", 1)[0]
    assert "width: 100%;" in battle_card
    assert "max-width: none;" in battle_card
    assert "background: transparent;" in battle_card
    assert "border: 0;" in battle_card
    assert "box-shadow: none;" in battle_card
    assert "padding: 0;" in battle_card
    desktop_poster = styles.split(".contender-poster-wrap {", 1)[1].split("}", 1)[0]
    assert "width: min(100%, clamp(180px, 22vw, 250px), max(150px, calc(66.667svh - 370px)));" in desktop_poster
    assert "aspect-ratio: 2 / 3;" in desktop_poster
    mobile = styles.split("@media (max-width: 640px) {", 1)[1]
    assert "grid-template-columns: repeat(2, minmax(0, 1fr));" in mobile
    poster = mobile.split(".contender-poster-wrap {", 1)[1].split("}", 1)[0]
    assert "width: min(100%, clamp(128px, 34vw, 170px));" in poster
    assert "aspect-ratio: 2 / 3;" in poster


def test_saved_and_search_chips_show_full_names_without_ellipsis() -> None:
    styles = (APP_ROOT / "static" / "styles.css").read_text()
    saved_chip = styles.split(".saved-chip {", 1)[1].split("}", 1)[0]
    assert "max-width: 100%;" in saved_chip
    assert "overflow-wrap: anywhere;" in saved_chip
    assert "text-overflow: ellipsis;" not in saved_chip
    candidates = styles.split(".candidate-strip .saved-chip {", 1)[1].split("}", 1)[0]
    assert "white-space: normal;" in candidates
    assert "overflow-wrap: anywhere;" in candidates


def test_add_movie_uses_back_label_and_unrated_selection_is_inline() -> None:
    page = html.fromstring(
        (APP_ROOT / "static" / "index.html").read_text()
    )
    assert page.get_element_by_id("addBinaryUndoBtn").text_content().strip() == "↶ Back"
    assert not page.xpath("//*[@id='unratedDialog']")
    assert page.get_element_by_id("desktopIncludeUnrated").get("type") == "checkbox"
    assert page.get_element_by_id("mobileIncludeUnrated").get("type") == "checkbox"


def test_full_list_sort_toolbar_has_no_title_filter() -> None:
    page = html.fromstring(
        (APP_ROOT / "static" / "index.html").read_text()
    )
    assert not page.xpath("//*[@id='step2SearchInput']")
    assert page.get_element_by_id("step3SearchInput") is not None


def test_normalize_username() -> None:
    assert normalize_username("dave") == "dave"
    assert normalize_username("@Dave") == "dave"
    assert normalize_username("https://letterboxd.com/karsten/films/") == "karsten"
    assert normalize_username("letterboxd.com/test_user-1/") == "test_user-1"


def test_parse_films_page_html() -> None:
    sample_html = """
    <html>
      <head><title>Jane Doe’s films • Letterboxd</title></head>
      <body>
        <h1 class="section-heading"><span class="tooltip" title="142 films">Watched</span></h1>
        <div class="paginate-pages"><ul><li><a href="/jane/films/page/2/">2</a></li></ul></div>
        <ul>
          <li class="griditem">
            <div class="react-component"
                 data-item-name="Parasite (2019)"
                 data-item-full-display-name="Parasite (2019)"
                 data-item-slug="parasite-2019"
                 data-item-link="/film/parasite-2019/"
                 data-resolvable-poster-path='{"postered":{"uid":"film:426406"},"hasDefaultPoster":true,"cacheBustingKey":"abc12345"}'>
              <img alt="Parasite" />
            </div>
            <p class="poster-viewingdata">
              <span class="rating -micro -darker rated-10">★★★★★</span>
              <span class="like liked-micro has-icon icon-liked icon-16"></span>
            </p>
          </li>
          <li class="griditem">
            <div class="react-component"
                 data-item-name="Primer (2004)"
                 data-item-full-display-name="Primer (2004)"
                 data-item-slug="primer"
                 data-item-link="/film/primer/">
              <img alt="Primer" />
            </div>
            <p class="poster-viewingdata"></p>
          </li>
        </ul>
      </body>
    </html>
    """
    films, meta = parse_films_page_html(sample_html)
    assert meta["display_name"] == "Jane Doe"
    assert meta["total_films_hint"] == 142
    assert meta["total_pages"] == 2
    assert len(films) == 2

    assert films[0].title == "Parasite"
    assert films[0].year == 2019
    assert films[0].original_rating == 5.0
    assert films[0].liked is True
    assert films[0].poster_url == (
        "https://a.ltrbxd.com/resized/film-poster/4/2/6/4/0/6/426406-parasite-2019-0-150-0-225-crop.jpg?v=abc12345"
    )

    assert films[1].title == "Primer"
    assert films[1].year == 2004
    assert films[1].original_rating is None
    assert films[1].liked is False


def test_sort_films_by_rating_and_symmetric_normal_curve() -> None:
    raw_films = [
        {
            "id": str(i),
            "slug": f"film-{i}",
            "title": f"Film {i}",
            "year": 2020,
            "full_title": f"Film {i} (2020)",
            "letterboxd_uri": f"https://letterboxd.com/film/film-{i}/",
            "poster_url": None,
            "original_rating": 4.0 if i <= 50 else (5.0 if i <= 75 else 3.0),
            "liked": (i % 2 == 0),
            "watched_order": i,
        }
        for i in range(1, 101)
    ]

    sorted_by_rating = sort_films_by_rating(raw_films, include_unrated=True)
    # 5.0★ films must appear first, then 4.0★, then 3.0★
    assert sorted_by_rating[0]["original_rating"] == 5.0
    assert sorted_by_rating[24]["original_rating"] == 5.0
    assert sorted_by_rating[25]["original_rating"] == 4.0
    assert sorted_by_rating[-1]["original_rating"] == 3.0

    # Symmetric Gaussian allocation for N=100
    counts = allocate_bucket_counts(100, mean=2.75, bias=0, std_dev=1.0)
    assert sum(counts.values()) == 100
    assert counts[0.5] == counts[5.0]
    assert counts[1.0] == counts[4.5]
    assert counts[1.5] == counts[4.0]
    assert counts[2.0] == counts[3.5]
    assert counts[2.5] == counts[3.0]
    # Peak is at 2.5★ and 3.0★, tails at 0.5★ and 5.0★
    assert counts[3.0] > counts[4.0] > counts[4.5] > counts[5.0] > 0

    normal = compute_normal_curve_assignments(sorted_by_rating, mean=2.75, bias=0, std_dev=1.0)
    assert normal["total_films"] == 100
    assert normal["films"][0]["final_rank"] == 1
    assert normal["films"][0]["normal_rating"] == 5.0
    assert normal["films"][-1]["final_rank"] == 100
    assert normal["films"][-1]["normal_rating"] == 0.5
    assert normal["stats"]["mean_normal"] == 2.75


def test_preference_curve_matches_original_gaussian_and_favors_good_movies() -> None:
    import math

    gaussian = {stars: math.exp(-0.5 * ((stars - 2.75) / 1.0) ** 2)
                for stars in STAR_BUCKETS}
    normalizer = sum(gaussian.values())
    default = compute_bucket_probabilities()
    assert all(abs(default[stars] - gaussian[stars] / normalizer) < 1e-12
               for stars in STAR_BUCKETS)
    assert all(abs(default[stars] - default[5.5 - stars]) < 1e-12
               for stars in STAR_BUCKETS)

    def moments(probs):
        mean = sum(stars * chance for stars, chance in probs.items())
        variance = sum((stars - mean) ** 2 * chance for stars, chance in probs.items())
        skew = sum((stars - mean) ** 3 * chance for stars, chance in probs.items())
        return mean, skew / variance ** 1.5

    mild = compute_bucket_probabilities(bias=1)
    stronger = compute_bucket_probabilities(bias=2)
    assert moments(default)[0] == 2.75
    assert moments(default)[1] == 0
    assert moments(mild)[0] > 3.1
    assert moments(mild)[1] < 0
    assert moments(stronger)[0] > moments(mild)[0]
    assert stronger[5.0] > mild[5.0] > default[5.0]
    narrow = compute_bucket_probabilities(std_dev=0.55)
    wide = compute_bucket_probabilities(std_dev=1.6)
    assert narrow[2.5] > default[2.5] > wide[2.5]
    for mean, bias, spread in ((2.75, 0, 1), (2.75, 1, 1), (3.5, 2, 1.6)):
        assert sum(allocate_bucket_counts(297, mean, bias, spread).values()) == 297

    single = compute_normal_curve_assignments(
        [{"slug": "one", "original_rating": 3.0}], bias=1
    )
    assert 2.75 < single["films"][0]["continuous_normal_score"] < 5.0
    assert compute_normal_curve_assignments(
        [{"slug": "one", "original_rating": 3.0}]
    )["films"][0]["continuous_normal_score"] == 2.75


def test_csv_import_and_export() -> None:
    csv_input = """Date,Name,Year,Letterboxd URI,Rating
2025-01-01,Mulholland Drive,2001,https://boxd.it/297o,5
2025-01-02,In the Mood for Love,2000,https://boxd.it/29tE,4.5
2025-01-03,Mystery Film,2022,https://boxd.it/xxxx,
"""
    parsed = parse_letterboxd_csv(csv_input, username="cinephile")
    assert parsed["total_films"] == 3
    assert parsed["rated_films_count"] == 2
    assert parsed["unrated_films_count"] == 1

    sorted_films = sort_films_by_rating(parsed["films"], include_unrated=True)
    normal = compute_normal_curve_assignments(sorted_films)
    exported = export_normal_curve_csv(normal["films"])
    assert "Mulholland Drive" in exported
    assert "In the Mood for Love" in exported
    assert "ContinuousNormalScore" in exported
    assert format_stars(4.5) == "★★★★½"
    assert len(compute_bucket_probabilities()) == len(STAR_BUCKETS)

    # Verify slugify_title and exported CSV round-trip preserve exact year-disambiguated slugs
    assert slugify_title("WALL·E") == "walle"
    assert slugify_title("Amélie") == "amelie"
    assert slugify_title("Shōgun") == "shogun"

    normal["films"][0]["slug"] = "parasite-2019"
    normal["films"][0]["id"] = "426406"
    normal["films"][0]["letterboxd_uri"] = "https://letterboxd.com/film/parasite-2019/"
    round_trip_csv = export_normal_curve_csv(normal["films"])
    reimported = parse_letterboxd_csv(round_trip_csv, username="cinephile")
    assert reimported["films"][0]["slug"] == "parasite-2019"
    assert reimported["films"][0]["id"] == "426406"
    assert reimported["films"][0]["letterboxd_uri"] == "https://letterboxd.com/film/parasite-2019/"


def test_normal_curve_10000_movies() -> None:
    films_10000 = [
        {
            "id": str(i),
            "slug": f"movie-{i}",
            "title": f"Movie {i}",
            "year": 2000 + (i % 26),
            "full_title": f"Movie {i}",
            "letterboxd_uri": f"https://letterboxd.com/film/movie-{i}/",
            "poster_url": None,
            "original_rating": ((i % 10) + 1) / 2.0,
            "liked": False,
            "watched_order": i,
        }
        for i in range(1, 10001)
    ]
    sorted_10000 = sort_films_by_rating(films_10000, include_unrated=True)
    normal_10000 = compute_normal_curve_assignments(sorted_10000, mean=2.75, bias=0, std_dev=1.0)
    assert normal_10000["total_films"] == 10000
    assert normal_10000["films"][0]["final_rank"] == 1
    assert normal_10000["films"][-1]["final_rank"] == 10000
    assert sum(b["normal_count"] for b in normal_10000["buckets"]) == 10000
    assert normal_10000["stats"]["mean_normal"] == 2.75
