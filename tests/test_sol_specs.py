from scripts.phase2.catalog_profiler import _extract_specs
from scripts.phase2.query_analyzer import QueryAnalyzer


def test_capacity_and_clocks_are_not_weight():
    specs, _ = _extract_specs({"title": "16GB DDR4 256GB SSD 2.3GHz 4.1 lbs"})
    assert specs["weight_portability"] == "4.1 lbs"


def test_dimensions_are_not_screen_size():
    specs, _ = _extract_specs({"details": {"Product Dimensions":"10 x 9 x 0.44 inches"}})
    assert "display" not in specs


def test_duplicate_constraint_removed():
    state = QueryAnalyzer().analyze("A laptop with 15 inches display and 15 inches display")
    assert len(state.hard_constraints) == 1


def test_sterling_is_neither_mass_nor_usd():
    q = QueryAnalyzer().analyze("I want to pay no more than GBP 300 pounds for it.")
    assert not q.hard_constraints and "weight_portability" not in q.target_attributes
    q = QueryAnalyzer().analyze("A laptop under 5 pounds for \u00a3300 pounds")
    assert len(q.hard_constraints) == 1 and q.hard_constraints[0].value < 2300
