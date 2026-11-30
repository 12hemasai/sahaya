"""Writes numbers as Telugu words before speech: the voice model often misreads digits ("30" as "300")."""

import re

ONES = ["సున్నా", "ఒకటి", "రెండు", "మూడు", "నాలుగు", "ఐదు", "ఆరు", "ఏడు", "ఎనిమిది", "తొమ్మిది", "పది", "పదకొండు", "పన్నెండు",
        "పదమూడు", "పద్నాలుగు", "పదిహేను", "పదహారు", "పదిహేడు", "పద్దెనిమిది", "పందొమ్మిది"]
TENS = ["", "", "ఇరవై", "ముప్పై", "నలభై", "యాభై", "అరవై", "డెబ్బై", "ఎనభై", "తొంభై"]
TELUGU = re.compile("[ఀ-౿]")
NUMBER = r"\d{1,3}(?:,\d{2,3})+(?:\.\d+)?|\d+(?:\.\d+)?"


def words(number):
    if number < 20:
        return ONES[number]
    if number < 100:
        return TENS[number // 10] + (f" {ONES[number % 10]}" if number % 10 else "")
    if number < 1000:
        hundreds, rest = divmod(number, 100)
        if not rest:
            return "వంద" if hundreds == 1 else f"{ONES[hundreds]} వందలు"
        return f"నూట {words(rest)}" if hundreds == 1 else f"{ONES[hundreds]} వందల {words(rest)}"
    for size, one, many, joined in ((10_000_000, "కోటి", "కోట్లు", "కోట్ల"), (100_000, "లక్ష", "లక్షలు", "లక్షల"), (1000, "వెయ్యి", "వేలు", "వేల")):
        if number >= size:
            count, rest = divmod(number, size)
            if count == 1:
                return one + (f" {words(rest)}" if rest else "")
            return f"{words(count)} {joined if rest else many}" + (f" {words(rest)}" if rest else "")
    return str(number)


def say(token):
    whole, _, decimals = token.replace(",", "").partition(".")
    if len(whole) > 8 or (len(whole) > 1 and whole.startswith("0")):  # phone numbers, codes: digit by digit
        return " ".join(ONES[int(digit)] for digit in whole)
    spoken = words(int(whole))
    if decimals and decimals.strip("0"):
        spoken += " పాయింట్ " + " ".join(ONES[int(digit)] for digit in decimals)
    return spoken


def speakable(text):
    """Only Telugu text is changed."""
    if not TELUGU.search(text):
        return text
    text = re.sub(rf"(?:₹|Rs\.?)\s*({NUMBER})(?!\s*రూపాయ)", r"\1 రూపాయలు", text)
    text = re.sub(rf"(?:₹|Rs\.?)\s*({NUMBER})", r"\1", text)
    text = re.sub(r"°\s*C\b|°", " డిగ్రీలు", text)
    text = re.sub(rf"({NUMBER})\s*%", r"\1 శాతం", text)
    # 8:30 -> "ఎనిమిది ముప్పై", 9:00 -> "తొమ్మిది"
    text = re.sub(r"\b(\d{1,2}):(\d{2})\b", lambda m: m.group(1) if m.group(2) == "00" else f"{m.group(1)} {int(m.group(2))}", text)
    text = re.sub(r"\b(\d{1,2})\s*(?:-|–|నుండి)\s*(\d{1,2})(?=\s*(?:నిమిష|గంట|రోజు|సార్లు))", r"\1 నుండి \2", text)
    return re.sub(r"\s+", " ", re.sub(rf"(?<![A-Za-z\d])(?:{NUMBER})(?![A-Za-z\d])", lambda m: say(m.group(0)), text)).strip()
