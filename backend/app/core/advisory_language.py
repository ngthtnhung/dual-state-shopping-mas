from __future__ import annotations

import re
import unicodedata
from typing import Literal

ResponseLanguage = Literal["en", "vi"]

_VI_ACCENTS = re.compile(r"[ăâđêôơưàáảãạèéẻẽẹìíỉĩịòóỏõọùúủũụỳýỷỹỵ]", re.I)
_VI_PHRASES: dict[str, str] = {
    "tim giup toi": "find me",
    "tim cho toi": "find me",
    "hay tim cho toi": "find me",
    "toi dang tim": "find me",
    "toi muon tim": "find me",
    "toi muon": "i need",
    "toi can": "i need",
    "minh can": "i need",
    "minh muon": "i need",
    "tu van cho toi": "recommend",
    "tu van": "recommend",
    "goi y": "recommend",
    "de xuat": "recommend",
    "can tim": "find",
    "tim": "find",
    "mot chiec": "a",
    "mot": "a",
    "may tinh xach tay": "laptop",
    "de di hoc": "for school",
    "de hoc tap": "for school",
    "cho hoc sinh": "for school",
    "di hoc": "for school",
    "hoc tap": "school",
    "sinh vien": "student",
    "van phong": "office",
    "mong nhe": "lightweight",
    "nhe gon": "lightweight",
    "nhe": "lightweight",
    "tot": "good",
    "gia re": "cheap",
    "be": "small",
    "nhanh": "fast",
    "man hinh": "screen",
    "thoi luong pin": "battery life",
    "pin lau": "long battery life",
    "pin": "battery",
    "trong luong": "weight",
    "dung luong luu tru": "storage",
    "o cung": "storage",
    "choi game": "gaming",
    "ngan sach": "budget",
    "toi thieu": "at least",
    "it nhat": "at least",
    "toi da": "at most",
    "khong qua": "at most",
    "duoi": "under",
    "tren": "above",
    "gio": "hours",
    "pao": "pounds",
    "pound": "pounds",
    "va": "and",
}
_PHRASE_PATTERN = re.compile(
    r"(?<!\w)(?:" + "|".join(re.escape(key) for key in sorted(_VI_PHRASES, key=len, reverse=True)) + r")(?!\w)"
)
_NEW_REQUEST = re.compile(
    r"^(?:(?:please|can you)\s+)?(?:find|recommend|suggest|show me|i need|i am looking for)\b"
)
_CONTINUATION = re.compile(r"\b(?:same|still|instead|those|these|another|other options|as before)\b")
_LAPTOP = re.compile(r"\b(?:laptops?|notebooks?|macbooks?)\b")
_VI_UNACCENTED_CUES = re.compile(
    r"\b(?:toi can|toi muon|tim giup|tim cho toi|tu van|goi y|mong nhe|de di hoc|pin lau|duoi(?=\s+\d))\b"
)

_ATTRIBUTES = {
    "display": "màn hình",
    "ram": "RAM",
    "battery": "thời lượng pin",
    "weight_portability": "trọng lượng",
    "storage": "lưu trữ",
    "performance": "hiệu năng",
    "operating_system": "hệ điều hành",
    "price": "giá",
}

_DECISION_TEXT = {
    "The query is vague on an attribute whose candidate-catalog values are sufficiently covered and differentiated.":
        "Yêu cầu còn mơ hồ về một thuộc tính mà danh mục có đủ dữ liệu và đủ khác biệt để hỏi làm rõ.",
    "No catalog candidates satisfy the parsed hard constraints and retrieval terms.":
        "Không tìm thấy sản phẩm thỏa các điều kiện bắt buộc và từ khóa đã phân tích.",
    "No unsupported product recommendation was generated.":
        "Hệ thống chỉ đề xuất khi có bằng chứng hỗ trợ.",
    "The evidence contains material spec/review or variant sentiment conflicts.":
        "Có xung đột đáng kể giữa thông số và đánh giá hoặc giữa các phiên bản sản phẩm.",
    "Conflicting review sentiment is disclosed and is not treated as verified product fact.":
        "Các đánh giá trái chiều được ghi rõ và không được coi là thông số đã xác minh.",
    "High-uncertainty requested attributes could not be clarified from sufficiently covered, differentiated catalog evidence.":
        "Danh mục chưa đủ dữ liệu để làm rõ các tiêu chí còn mơ hồ.",
    "No definitive recommendation is made for these unresolved preferences.":
        "Chưa có đề xuất chắc chắn cho các tiêu chí chưa được làm rõ.",
    "Requested attributes remain unsupported; specialized evidence agents are unavailable.":
        "Một số tiêu chí chưa có bằng chứng và tác tử chuyên trách hiện không khả dụng.",
    "Evidence agents could not recover all requested attributes; avoid a fully supported recommendation.":
        "Các tác tử chưa tìm đủ bằng chứng cho toàn bộ yêu cầu nên hệ thống chưa đưa ra đề xuất chắc chắn.",
    "Retrieved candidates lack citable evidence for a grounded recommendation.":
        "Các sản phẩm tìm được chưa có đủ bằng chứng có thể trích dẫn.",
    "Recommendations are limited to retrieved catalog candidates and carry source citations.":
        "Đề xuất dựa trên các sản phẩm tìm được trong danh mục và có trích dẫn nguồn.",
    "Review sentiment is experiential evidence, not a verified specification value.":
        "Cảm nhận từ đánh giá phản ánh trải nghiệm người mua và cần được phân biệt với thông số kỹ thuật.",
    "No recognizable laptop keywords or specification terms were detected; include a brand, feature, or spec such as RAM, storage, screen size, battery life, or budget.":
        "Hãy thêm thương hiệu, RAM, dung lượng lưu trữ, kích cỡ màn hình, thời lượng pin hoặc ngân sách để hệ thống có thể tra cứu.",
}

_ATTRIBUTE_NOTICES = {
    "Unresolved ambiguous attributes: ": "Tiêu chí còn mơ hồ",
    "Evidence is missing for: ": "Chưa có bằng chứng về",
    "These requested attributes are not supported by current extractors: ": "Hệ thống chưa trích xuất được",
    "Evidence remains incomplete for: ": "Bằng chứng còn thiếu về",
}


def contains_vietnamese(text: str) -> bool:
    return bool(_VI_ACCENTS.search(unicodedata.normalize("NFC", text)))


def normalize_advisory_query(text: str) -> tuple[str, bool]:
    """Adapt common Vietnamese laptop-shopping terms to the existing English analyzer."""
    ascii_text = "".join(
        char for char in unicodedata.normalize("NFD", text.casefold().replace("đ", "d"))
        if not unicodedata.combining(char)
    )
    if not contains_vietnamese(text) and not _VI_UNACCENTED_CUES.search(ascii_text):
        return text, False
    ascii_text = re.sub(r"\b(\d+(?:[.,]\d+)*)\s*(?:usd|do la|do)\b", r"$\1", ascii_text)
    ascii_text = re.sub(r"(?<=\d),(?=\d{1,2}\b)", ".", ascii_text)
    adapted = _PHRASE_PATTERN.sub(lambda match: _VI_PHRASES[match[0]], ascii_text)
    adapted = re.sub(r"[,!?]+(?=\s|$)", " ", adapted)
    return " ".join(adapted.split()), True


def is_new_laptop_request(query: str) -> bool:
    """Recognize standalone shopping requests after the previous request was answered."""
    folded = query.casefold()
    return bool(_NEW_REQUEST.match(folded) and _LAPTOP.search(folded) and not _CONTINUATION.search(folded))


def attribute_vi(attribute: str) -> str:
    return _ATTRIBUTES.get(attribute, attribute)


def decision_text_vi(text: str) -> str:
    if text in _DECISION_TEXT:
        return _DECISION_TEXT[text]
    for prefix, label in _ATTRIBUTE_NOTICES.items():
        if text.startswith(prefix):
            attributes = text[len(prefix):].rstrip(".").split(", ")
            return f"{label}: {', '.join(map(attribute_vi, attributes))}."
    return text
