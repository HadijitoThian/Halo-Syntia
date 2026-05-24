# scripts/build_blueprint.py
# Generates a polished partner-facing PDF blueprint for Halo Syntia.
# Run:  python scripts/build_blueprint.py
# Output: docs/Halo-Syntia-Blueprint.pdf

import os
from datetime import datetime
from pathlib import Path

from reportlab.lib.pagesizes import A4
from reportlab.lib.units import mm
from reportlab.lib.colors import HexColor, white, black
from reportlab.lib.styles import ParagraphStyle, getSampleStyleSheet
from reportlab.lib.enums import TA_LEFT, TA_CENTER, TA_RIGHT
from reportlab.platypus import (
    BaseDocTemplate, PageTemplate, Frame, Paragraph, Spacer, PageBreak,
    Table, TableStyle, Image as RLImage, KeepTogether, Flowable
)

# ---------- Brand tokens ----------------------------------------------------

EMERALD = HexColor("#10b981")
EMERALD_DARK = HexColor("#059669")
EMERALD_SOFT = HexColor("#d1fae5")
SLATE_900 = HexColor("#0f172a")
SLATE_700 = HexColor("#334155")
SLATE_500 = HexColor("#64748b")
SLATE_300 = HexColor("#cbd5e1")
SLATE_100 = HexColor("#f1f5f9")
SLATE_50 = HexColor("#f8fafc")
AMBER = HexColor("#f59e0b")
ROSE = HexColor("#f43f5e")

ROOT = Path(__file__).resolve().parents[1]
OUT_PATH = ROOT / "docs" / "Halo-Syntia-Blueprint.pdf"
HERO_IMG = ROOT / "public" / "images" / "hero.jpg"
EDU_IMG = ROOT / "public" / "images" / "industry-education.jpg"
PROP_IMG = ROOT / "public" / "images" / "industry-property.jpg"
AUTO_IMG = ROOT / "public" / "images" / "industry-automotive.jpg"
SAAS_IMG = ROOT / "public" / "images" / "industry-saas.jpg"

# ---------- Styles ----------------------------------------------------------

BASE = getSampleStyleSheet()

style_eyebrow = ParagraphStyle(
    "eyebrow", parent=BASE["Normal"], fontName="Helvetica-Bold",
    textColor=EMERALD_DARK, fontSize=8.5, leading=12, spaceAfter=4,
    alignment=TA_LEFT, letterSpacing=1.5
)
style_h1 = ParagraphStyle(
    "h1", parent=BASE["Normal"], fontName="Helvetica-Bold",
    textColor=SLATE_900, fontSize=28, leading=32, spaceAfter=14, alignment=TA_LEFT
)
style_h2 = ParagraphStyle(
    "h2", parent=BASE["Normal"], fontName="Helvetica-Bold",
    textColor=SLATE_900, fontSize=18, leading=22, spaceAfter=10, spaceBefore=4
)
style_h3 = ParagraphStyle(
    "h3", parent=BASE["Normal"], fontName="Helvetica-Bold",
    textColor=SLATE_900, fontSize=12.5, leading=16, spaceAfter=4, spaceBefore=8
)
style_body = ParagraphStyle(
    "body", parent=BASE["Normal"], fontName="Helvetica",
    textColor=SLATE_700, fontSize=10, leading=15, spaceAfter=6, alignment=TA_LEFT
)
style_body_white = ParagraphStyle(
    "body_white", parent=style_body, textColor=white
)
style_lead = ParagraphStyle(
    "lead", parent=BASE["Normal"], fontName="Helvetica",
    textColor=SLATE_700, fontSize=12, leading=18, spaceAfter=10
)
style_small = ParagraphStyle(
    "small", parent=BASE["Normal"], fontName="Helvetica",
    textColor=SLATE_500, fontSize=8.5, leading=12
)
style_small_white = ParagraphStyle(
    "small_white", parent=style_small, textColor=HexColor("#cbd5e1")
)
style_bullet = ParagraphStyle(
    "bullet", parent=style_body, leftIndent=14, bulletIndent=2, spaceAfter=3
)
style_kpi_num = ParagraphStyle(
    "kpi_num", fontName="Helvetica-Bold", textColor=SLATE_900,
    fontSize=22, leading=24, alignment=TA_CENTER
)
style_kpi_label = ParagraphStyle(
    "kpi_label", fontName="Helvetica", textColor=SLATE_500,
    fontSize=8, leading=10, alignment=TA_CENTER, spaceBefore=2
)

# ---------- Custom flowables ------------------------------------------------

class Hr(Flowable):
    """Thin horizontal rule."""
    def __init__(self, width, color=SLATE_300, thickness=0.5, space=4):
        super().__init__()
        self.width = width
        self.color = color
        self.thickness = thickness
        self.space = space

    def wrap(self, *_):
        return self.width, self.thickness + self.space * 2

    def draw(self):
        self.canv.setStrokeColor(self.color)
        self.canv.setLineWidth(self.thickness)
        self.canv.line(0, self.space, self.width, self.space)


class Pill(Flowable):
    """Rounded pill badge."""
    def __init__(self, text, bg=EMERALD_SOFT, fg=EMERALD_DARK, font_size=8):
        super().__init__()
        self.text = text
        self.bg = bg
        self.fg = fg
        self.font_size = font_size
        self.padding_x = 8
        self.padding_y = 4

    def wrap(self, *_):
        self._w = self.canv.stringWidth(self.text, "Helvetica-Bold", self.font_size) + self.padding_x * 2 if hasattr(self, 'canv') else (len(self.text) * 5 + self.padding_x * 2)
        self._h = self.font_size + self.padding_y * 2
        return self._w, self._h

    def draw(self):
        c = self.canv
        text_w = c.stringWidth(self.text, "Helvetica-Bold", self.font_size)
        w = text_w + self.padding_x * 2
        h = self.font_size + self.padding_y * 2
        c.setFillColor(self.bg)
        c.roundRect(0, 0, w, h, h / 2, fill=1, stroke=0)
        c.setFillColor(self.fg)
        c.setFont("Helvetica-Bold", self.font_size)
        c.drawString(self.padding_x, self.padding_y + 1, self.text)


# ---------- Page templates --------------------------------------------------

PAGE_W, PAGE_H = A4
MARGIN_X = 18 * mm
MARGIN_Y = 18 * mm
CONTENT_W = PAGE_W - 2 * MARGIN_X


def _draw_logo(canv, x, y, size=11):
    """Diamond logo + 'Halo Syntia' wordmark."""
    # Emerald rounded square with stylised triangle (echo of landing logo)
    box = 14
    canv.setFillColor(EMERALD)
    canv.roundRect(x, y - 2, box, box, 3, fill=1, stroke=0)
    canv.setStrokeColor(white)
    canv.setLineWidth(1.2)
    cx, cy = x + box / 2, y - 2 + box / 2
    canv.line(cx - 3.5, cy + 2.5, cx + 3.5, cy + 2.5)
    canv.line(cx - 3.5, cy + 2.5, cx, cy - 2.5)
    canv.line(cx + 3.5, cy + 2.5, cx, cy - 2.5)
    # Wordmark
    canv.setFont("Helvetica-Bold", size)
    canv.setFillColor(EMERALD_DARK)
    canv.drawString(x + box + 5, y + 2, "Halo")
    canv.setFillColor(SLATE_900)
    canv.drawString(x + box + 5 + canv.stringWidth("Halo ", "Helvetica-Bold", size), y + 2, " Syntia")


def header_footer(canv, doc):
    canv.saveState()
    # Header
    _draw_logo(canv, MARGIN_X, PAGE_H - MARGIN_Y + 4)
    canv.setFont("Helvetica", 8)
    canv.setFillColor(SLATE_500)
    canv.drawRightString(
        PAGE_W - MARGIN_X, PAGE_H - MARGIN_Y + 6, "Platform Blueprint · Konfidensial"
    )
    canv.setStrokeColor(SLATE_100)
    canv.setLineWidth(0.5)
    canv.line(MARGIN_X, PAGE_H - MARGIN_Y - 4, PAGE_W - MARGIN_X, PAGE_H - MARGIN_Y - 4)

    # Footer
    canv.setStrokeColor(SLATE_100)
    canv.line(MARGIN_X, MARGIN_Y - 4, PAGE_W - MARGIN_X, MARGIN_Y - 4)
    canv.setFont("Helvetica", 8)
    canv.setFillColor(SLATE_500)
    canv.drawString(MARGIN_X, MARGIN_Y - 14, f"© {datetime.now().year} Syntegra · halo.syntegra.co.id")
    canv.drawRightString(PAGE_W - MARGIN_X, MARGIN_Y - 14, f"Page {doc.page}")
    canv.restoreState()


def cover_page(canv, doc):
    """Bold emerald cover, no normal header/footer."""
    canv.saveState()
    # Background block
    canv.setFillColor(SLATE_900)
    canv.rect(0, 0, PAGE_W, PAGE_H, fill=1, stroke=0)
    # Emerald accent bar at top
    canv.setFillColor(EMERALD)
    canv.rect(0, PAGE_H - 8 * mm, PAGE_W, 8 * mm, fill=1, stroke=0)

    # Logo
    _draw_logo(canv, MARGIN_X, PAGE_H - 30 * mm, size=14)
    # Override after logo to ensure white on dark
    canv.setFont("Helvetica-Bold", 14)
    canv.setFillColor(EMERALD)
    canv.drawString(MARGIN_X + 19, PAGE_H - 30 * mm + 2, "Halo")
    canv.setFillColor(white)
    canv.drawString(MARGIN_X + 19 + canv.stringWidth("Halo ", "Helvetica-Bold", 14), PAGE_H - 30 * mm + 2, " Syntia")

    # Eyebrow
    canv.setFont("Helvetica-Bold", 9)
    canv.setFillColor(EMERALD)
    canv.drawString(MARGIN_X, PAGE_H - 75 * mm, "PLATFORM BLUEPRINT  ·  2026")

    # Hero title (multi-line)
    canv.setFont("Helvetica-Bold", 44)
    canv.setFillColor(white)
    canv.drawString(MARGIN_X, PAGE_H - 95 * mm, "AI Sales Pro 24/7")
    canv.drawString(MARGIN_X, PAGE_H - 110 * mm, "untuk SME Indonesia.")

    # Subtitle
    canv.setFont("Helvetica", 14)
    canv.setFillColor(HexColor("#94a3b8"))
    canv.drawString(MARGIN_X, PAGE_H - 128 * mm, "WhatsApp AI yang trained khusus untuk industrimu —")
    canv.drawString(MARGIN_X, PAGE_H - 138 * mm, "handle lead, jawab pertanyaan, dan close deal 24/7.")

    # Three-pill row
    pills = [("MULTI-TENANT", EMERALD_DARK), ("WHITE-LABEL", AMBER), ("PRODUCTION-READY", ROSE)]
    px = MARGIN_X
    for text, color in pills:
        text_w = canv.stringWidth(text, "Helvetica-Bold", 8)
        w = text_w + 16
        canv.setFillColor(color)
        canv.roundRect(px, PAGE_H - 158 * mm, w, 18, 9, fill=1, stroke=0)
        canv.setFillColor(white)
        canv.setFont("Helvetica-Bold", 8)
        canv.drawString(px + 8, PAGE_H - 158 * mm + 6, text)
        px += w + 8

    # Footer block on cover
    canv.setFillColor(EMERALD)
    canv.rect(0, 0, 8 * mm, PAGE_H, fill=1, stroke=0)

    canv.setFont("Helvetica-Bold", 10)
    canv.setFillColor(white)
    canv.drawString(MARGIN_X, 32 * mm, "Disiapkan untuk:")
    canv.setFont("Helvetica", 10)
    canv.setFillColor(HexColor("#94a3b8"))
    canv.drawString(MARGIN_X, 26 * mm, "[Partner Name]")

    canv.setFont("Helvetica-Bold", 10)
    canv.setFillColor(white)
    canv.drawRightString(PAGE_W - MARGIN_X, 32 * mm, "Disiapkan oleh:")
    canv.setFont("Helvetica", 10)
    canv.setFillColor(HexColor("#94a3b8"))
    canv.drawRightString(PAGE_W - MARGIN_X, 26 * mm, "Hadi · Syntegra")

    canv.setFont("Helvetica", 8)
    canv.setFillColor(HexColor("#64748b"))
    canv.drawString(MARGIN_X, 14 * mm, "halo.syntegra.co.id   ·   halo@syntegra.co.id")
    canv.drawRightString(PAGE_W - MARGIN_X, 14 * mm, datetime.now().strftime("%B %Y"))
    canv.restoreState()


# ---------- Helper builders -------------------------------------------------

def kpi_row(items):
    """items = list of (number, label). Returns a Table flowable."""
    cells = []
    for num, label in items:
        cells.append(
            [Paragraph(num, style_kpi_num), Paragraph(label, style_kpi_label)]
        )
    inner_tables = []
    for cell in cells:
        t = Table([[cell[0]], [cell[1]]], colWidths=[CONTENT_W / len(items) - 8])
        t.setStyle(TableStyle([
            ("BACKGROUND", (0, 0), (-1, -1), SLATE_50),
            ("BOX", (0, 0), (-1, -1), 0.5, SLATE_100),
            ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
            ("TOPPADDING", (0, 0), (-1, -1), 10),
            ("BOTTOMPADDING", (0, 0), (-1, -1), 10),
        ]))
        inner_tables.append(t)
    row = Table([inner_tables], colWidths=[CONTENT_W / len(items)] * len(items))
    row.setStyle(TableStyle([
        ("LEFTPADDING", (0, 0), (-1, -1), 4),
        ("RIGHTPADDING", (0, 0), (-1, -1), 4),
        ("TOPPADDING", (0, 0), (-1, -1), 0),
        ("BOTTOMPADDING", (0, 0), (-1, -1), 0),
    ]))
    return row


def feature_card(emoji, title, body, accent=EMERALD):
    """Single card flowable. emoji arg kept for API compat but not rendered (Helvetica lacks emoji glyphs)."""
    inner = [
        Paragraph(f'<font color="{SLATE_900.hexval()}"><b>{title}</b></font>', style_h3),
        Paragraph(body, style_body),
    ]
    t = Table([[inner]], colWidths=[(CONTENT_W - 16) / 2])
    t.setStyle(TableStyle([
        ("BACKGROUND", (0, 0), (-1, -1), white),
        ("BOX", (0, 0), (-1, -1), 0.5, SLATE_100),
        ("LEFTPADDING", (0, 0), (-1, -1), 14),
        ("RIGHTPADDING", (0, 0), (-1, -1), 14),
        ("TOPPADDING", (0, 0), (-1, -1), 14),
        ("BOTTOMPADDING", (0, 0), (-1, -1), 14),
        ("LINEBEFORE", (0, 0), (0, 0), 3, accent),
    ]))
    return t


def two_col_cards(left, right):
    t = Table([[left, right]], colWidths=[CONTENT_W / 2, CONTENT_W / 2])
    t.setStyle(TableStyle([
        ("LEFTPADDING", (0, 0), (-1, -1), 0),
        ("RIGHTPADDING", (0, 0), (-1, -1), 0),
        ("TOPPADDING", (0, 0), (-1, -1), 0),
        ("BOTTOMPADDING", (0, 0), (-1, -1), 0),
        ("VALIGN", (0, 0), (-1, -1), "TOP"),
    ]))
    return t


def industry_card(img_path, title, desc):
    img = RLImage(str(img_path), width=(CONTENT_W - 24) / 2, height=70)
    title_p = Paragraph(f'<b>{title}</b>', style_h3)
    desc_p = Paragraph(desc, style_small)
    t = Table(
        [[img], [title_p], [desc_p]],
        colWidths=[(CONTENT_W - 24) / 2]
    )
    t.setStyle(TableStyle([
        ("BACKGROUND", (0, 0), (-1, -1), white),
        ("BOX", (0, 0), (-1, -1), 0.5, SLATE_100),
        ("LEFTPADDING", (0, 0), (-1, -1), 10),
        ("RIGHTPADDING", (0, 0), (-1, -1), 10),
        ("TOPPADDING", (0, 0), (-1, -1), 0),
        ("BOTTOMPADDING", (0, 0), (-1, -1), 10),
        ("TOPPADDING", (0, 0), (0, 0), 0),
    ]))
    return t


def two_col(left, right, widths=None):
    widths = widths or [CONTENT_W / 2, CONTENT_W / 2]
    t = Table([[left, right]], colWidths=widths)
    t.setStyle(TableStyle([
        ("LEFTPADDING", (0, 0), (-1, -1), 0),
        ("RIGHTPADDING", (0, 0), (-1, -1), 0),
        ("TOPPADDING", (0, 0), (-1, -1), 0),
        ("BOTTOMPADDING", (0, 0), (-1, -1), 0),
        ("VALIGN", (0, 0), (-1, -1), "TOP"),
    ]))
    return t


def section_eyebrow(label, title):
    return [
        Paragraph(label, style_eyebrow),
        Paragraph(title, style_h1),
    ]


def stack(*items):
    """Build a 1-col table from a list of flowables (used for grouping in a cell)."""
    rows = [[x] for x in items if x is not None]
    t = Table(rows, colWidths=[CONTENT_W / 2 - 6])
    t.setStyle(TableStyle([
        ("LEFTPADDING", (0, 0), (-1, -1), 0),
        ("RIGHTPADDING", (0, 0), (-1, -1), 0),
        ("TOPPADDING", (0, 0), (-1, -1), 2),
        ("BOTTOMPADDING", (0, 0), (-1, -1), 2),
    ]))
    return t


def pricing_card(title, price, period, audience, features, highlight=False):
    title_color = white if highlight else SLATE_500
    price_color = white if highlight else SLATE_900
    body_color = HexColor("#cbd5e1") if highlight else SLATE_700
    audience_color = HexColor("#94a3b8") if highlight else SLATE_500
    bg = SLATE_900 if highlight else white
    border = EMERALD if highlight else SLATE_100
    border_w = 1.5 if highlight else 0.5

    rows = []
    rows.append([Paragraph(
        f'<font name="Helvetica-Bold" size="8" color="{title_color.hexval()}">{title.upper()}</font>',
        ParagraphStyle("t", fontName="Helvetica-Bold", fontSize=8, leading=10, alignment=TA_LEFT, textColor=title_color)
    )])
    rows.append([Paragraph(
        f'<font name="Helvetica-Bold" size="22" color="{price_color.hexval()}">{price}</font> '
        f'<font name="Helvetica" size="9" color="{audience_color.hexval()}">{period}</font>',
        ParagraphStyle("p", fontName="Helvetica", fontSize=10, leading=24, alignment=TA_LEFT)
    )])
    rows.append([Paragraph(
        f'<font color="{audience_color.hexval()}">{audience}</font>',
        ParagraphStyle("a", fontName="Helvetica", fontSize=9, leading=12, alignment=TA_LEFT, spaceAfter=6, textColor=audience_color)
    )])
    for feat in features:
        ok = feat.startswith("+")
        text = feat[1:].strip()
        mark = "✓" if ok else "—"
        color = EMERALD if ok else HexColor("#94a3b8")
        rows.append([Paragraph(
            f'<font color="{color.hexval()}"><b>{mark}</b></font>&nbsp;&nbsp;'
            f'<font color="{body_color.hexval()}">{text}</font>',
            ParagraphStyle("f", fontName="Helvetica", fontSize=9, leading=14, alignment=TA_LEFT, textColor=body_color)
        )])

    t = Table(rows, colWidths=[CONTENT_W / 3 - 8])
    t.setStyle(TableStyle([
        ("BACKGROUND", (0, 0), (-1, -1), bg),
        ("BOX", (0, 0), (-1, -1), border_w, border),
        ("LEFTPADDING", (0, 0), (-1, -1), 14),
        ("RIGHTPADDING", (0, 0), (-1, -1), 14),
        ("TOPPADDING", (0, 0), (-1, -1), 6),
        ("BOTTOMPADDING", (0, 0), (-1, -1), 6),
    ]))
    return t


def three_col(a, b, c):
    t = Table([[a, b, c]], colWidths=[CONTENT_W / 3, CONTENT_W / 3, CONTENT_W / 3])
    t.setStyle(TableStyle([
        ("LEFTPADDING", (0, 0), (-1, -1), 4),
        ("RIGHTPADDING", (0, 0), (-1, -1), 4),
        ("TOPPADDING", (0, 0), (-1, -1), 0),
        ("BOTTOMPADDING", (0, 0), (-1, -1), 0),
        ("VALIGN", (0, 0), (-1, -1), "TOP"),
    ]))
    return t


def stack_full(*items):
    """Stack with full content width."""
    rows = [[x] for x in items if x is not None]
    t = Table(rows, colWidths=[CONTENT_W])
    t.setStyle(TableStyle([
        ("LEFTPADDING", (0, 0), (-1, -1), 0),
        ("RIGHTPADDING", (0, 0), (-1, -1), 0),
        ("TOPPADDING", (0, 0), (-1, -1), 2),
        ("BOTTOMPADDING", (0, 0), (-1, -1), 2),
    ]))
    return t


# ---------- Build document --------------------------------------------------

def build():
    OUT_PATH.parent.mkdir(parents=True, exist_ok=True)
    doc = BaseDocTemplate(
        str(OUT_PATH), pagesize=A4,
        leftMargin=MARGIN_X, rightMargin=MARGIN_X,
        topMargin=MARGIN_Y + 12, bottomMargin=MARGIN_Y + 4,
        title="Halo Syntia — Platform Blueprint",
        author="Syntegra",
        subject="AI Sales Pro 24/7 untuk SME Indonesia",
    )

    cover_frame = Frame(0, 0, PAGE_W, PAGE_H, leftPadding=0, rightPadding=0, topPadding=0, bottomPadding=0, id="cover")
    content_frame = Frame(
        MARGIN_X, MARGIN_Y,
        PAGE_W - 2 * MARGIN_X, PAGE_H - 2 * MARGIN_Y - 8,
        leftPadding=0, rightPadding=0, topPadding=4, bottomPadding=0,
        id="content"
    )

    doc.addPageTemplates([
        PageTemplate(id="Cover", frames=[cover_frame], onPage=cover_page),
        PageTemplate(id="Content", frames=[content_frame], onPage=header_footer),
    ])

    story = []

    # === COVER (handled by cover_page; just push a blank flowable + break)
    story.append(Spacer(1, 1))
    story.append(PageBreak())

    # Switch to content template from page 2 onward
    from reportlab.platypus.doctemplate import NextPageTemplate
    # Set NextPageTemplate so subsequent pages use content layout
    story.insert(0, NextPageTemplate("Content"))

    # === PAGE 2 — The Opportunity =====================================
    story += section_eyebrow("01  ·  THE OPPORTUNITY", "Bisnis kehilangan lead<br/>setiap malam.")
    story.append(Paragraph(
        "70% lead WhatsApp masuk di luar jam kerja. Customer chat jam 10 malam, tim baca jam 9 pagi — "
        "lead sudah dingin atau pindah ke kompetitor. Untuk SME Indonesia tanpa budget untuk hire 24/7 "
        "sales team, ini bocoran revenue diam-diam yang besar.",
        style_lead
    ))
    story.append(Spacer(1, 14))

    story.append(kpi_row([
        ("70%", "Lead masuk di luar jam kerja"),
        ("12 jam", "Average response time SME"),
        ("Rp 25 jt", "Avg lost revenue / bulan / SME"),
        ("50K+", "SME Indonesia di WhatsApp"),
    ]))
    story.append(Spacer(1, 18))

    story.append(Paragraph("Yang sudah ada di market — dan kenapa belum cukup", style_h2))
    story.append(Paragraph(
        "<b>Chatbot rule-based</b> (Manychat, Botpress) — kaku, ketahuan AI, customer langsung skip. "
        "<b>Generic AI bots</b> (ChatGPT wrapper) — nggak ngerti konteks bisnis, jawab basa-basi. "
        "<b>Outsource CS</b> — mahal, susah scale, kualitas inconsistent. "
        "<br/><br/>"
        "<b>Halo Syntia</b> = AI sales senior + knowledge pack spesifik per industri + memory per customer "
        "+ handover ke manusia saat dibutuhkan. Dengan harga subscription SME Indonesia yang masuk akal.",
        style_body
    ))

    story.append(PageBreak())

    # === PAGE 3 — What We Built =======================================
    story += section_eyebrow("02  ·  WHAT WE BUILT", "Platform multi-tenant, white-label, production-ready.")
    story.append(Paragraph(
        "Satu Railway deploy melayani N tenant SME. Setiap tenant punya knowledge pack, sales scripts, "
        "staff routing, dan nomor WhatsApp sendiri. Bot di-trained khusus untuk industri mereka.",
        style_lead
    ))
    story.append(Spacer(1, 10))

    # Features grid
    features = [
        ("🎯", "Sales Arc 7-Tahap", "Discovery → Vision → Match → Anchor → Reveal → Close. Tidak pernah lead dengan harga. Battle-tested di SpecTa Education."),
        ("🇮🇩", "Bahasa Indonesia Native", "Mirroring tone, formalitas, dan emoji customer. Auto-switch ke English saat customer switch."),
        ("📸", "Vision OCR + Interpretasi", "Customer kirim rapor, brosur, KTP, STNK — Gemini extract, DeepSeek interpret dengan knowledge pack tenant."),
        ("🔄", "Smart Escalation", "Hot lead / pertanyaan complex otomatis routing ke staff yang tepat (per area, per spesialisasi)."),
        ("🧬", "Memory Per Customer", "AI inget nama, anak, budget, area. Customer balik chat 1 minggu kemudian — nggak ulang dari nol."),
        ("📊", "Lead Tracking", "Dashboard real-time: lead masuk, sales arc stage, conversion rate, response time per tenant."),
    ]
    rows = []
    for i in range(0, len(features), 2):
        left = feature_card(*features[i])
        right = feature_card(*features[i + 1]) if i + 1 < len(features) else Spacer(1, 1)
        rows.append([left, right])
    feat_table = Table(rows, colWidths=[CONTENT_W / 2 - 4, CONTENT_W / 2 - 4])
    feat_table.setStyle(TableStyle([
        ("LEFTPADDING", (0, 0), (-1, -1), 0),
        ("RIGHTPADDING", (0, 0), (-1, -1), 0),
        ("TOPPADDING", (0, 0), (-1, -1), 4),
        ("BOTTOMPADDING", (0, 0), (-1, -1), 4),
        ("VALIGN", (0, 0), (-1, -1), "TOP"),
    ]))
    story.append(feat_table)

    story.append(PageBreak())

    # === PAGE 4 — How It Works (3-step) ===============================
    story += section_eyebrow("03  ·  HOW IT WORKS", "Dari onboarding sampai live, cuma 7 hari.")
    story.append(Paragraph(
        "Tenant tidak perlu tech team. Mereka cerita bisnis 60 menit, kami yang train AI-nya, "
        "lalu connect ke WhatsApp Business Cloud API mereka.",
        style_lead
    ))
    story.append(Spacer(1, 12))

    def step_card(num, emoji, title, body):
        # emoji arg kept for API compat; not rendered (Helvetica lacks emoji glyphs)
        rows = [
            [Paragraph(f'<font color="{EMERALD_DARK.hexval()}" size="42"><b>{num}</b></font>',
                ParagraphStyle("n", fontName="Helvetica-Bold", fontSize=42, leading=44, textColor=EMERALD_DARK))],
            [Paragraph(f'<b>{title}</b>', style_h3)],
            [Paragraph(body, style_body)],
        ]
        t = Table(rows, colWidths=[CONTENT_W / 3 - 8])
        t.setStyle(TableStyle([
            ("BACKGROUND", (0, 0), (-1, -1), SLATE_50),
            ("BOX", (0, 0), (-1, -1), 0.5, SLATE_100),
            ("LEFTPADDING", (0, 0), (-1, -1), 14),
            ("RIGHTPADDING", (0, 0), (-1, -1), 14),
            ("TOPPADDING", (0, 0), (-1, -1), 6),
            ("BOTTOMPADDING", (0, 0), (-1, -1), 6),
        ]))
        return t

    story.append(three_col(
        step_card("01", "📞", "Onboarding Call", "60 menit: business identity, products, pricing, sales scripts, staff directory, escalation rules. Kami catat semuanya."),
        step_card("02", "🧠", "AI Training", "3-5 hari: tim Syntegra training AI dengan knowledge pack spesifik. Sales arc + objection handlers + industry rules baked in."),
        step_card("03", "🚀", "Live di WhatsApp", "Connect ke nomor WhatsApp Business tenant. AI mulai handle 24/7. Tenant monitor di dashboard, intervene kapan saja."),
    ))
    story.append(Spacer(1, 18))

    # Architecture diagram (text-based)
    story.append(Paragraph("Architecture pipeline", style_h2))
    arch_rows = [
        ["WhatsApp message", "→", "Webhook /webhook"],
        ["Webhook resolves tenant", "→", "by phone_number_id"],
        ["Load tenant context", "→", "knowledge pack, scripts, staff, area routing"],
        ["Compose system prompt", "→", "universal rules + tenant-specific blocks"],
        ["If media: Gemini OCR pass", "→", "Then DeepSeek interpret with tenant knowledge"],
        ["DeepSeek generates reply", "→", "Multi-bubble auto-split"],
        ["Send via tenant's token", "→", "Logged in Postgres (tenant_id scoped)"],
    ]
    arch_table = Table(arch_rows, colWidths=[CONTENT_W * 0.45, 12, CONTENT_W * 0.55 - 12])
    arch_table.setStyle(TableStyle([
        ("FONTNAME", (0, 0), (-1, -1), "Helvetica"),
        ("FONTSIZE", (0, 0), (-1, -1), 9.5),
        ("TEXTCOLOR", (0, 0), (0, -1), SLATE_900),
        ("TEXTCOLOR", (1, 0), (1, -1), EMERALD_DARK),
        ("TEXTCOLOR", (2, 0), (2, -1), SLATE_500),
        ("FONTNAME", (0, 0), (0, -1), "Helvetica-Bold"),
        ("FONTNAME", (1, 0), (1, -1), "Helvetica-Bold"),
        ("LINEBELOW", (0, 0), (-1, -2), 0.3, SLATE_100),
        ("LEFTPADDING", (0, 0), (-1, -1), 8),
        ("RIGHTPADDING", (0, 0), (-1, -1), 8),
        ("TOPPADDING", (0, 0), (-1, -1), 7),
        ("BOTTOMPADDING", (0, 0), (-1, -1), 7),
        ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
    ]))
    story.append(arch_table)

    story.append(PageBreak())

    # === PAGE 5 — Industries ==========================================
    story += section_eyebrow("04  ·  INDUSTRY TEMPLATES", "4 vertikal siap pakai. Custom on demand.")
    story.append(Paragraph(
        "Setiap industri punya sales arc, discovery questions, anchor strategy, dan objection patterns yang beda. "
        "Kami pre-build template-nya. Tenant tinggal isi nama produk + pricing.",
        style_lead
    ))
    story.append(Spacer(1, 12))

    industry_data = [
        (EDU_IMG, "Pendidikan",
         "Konsultan studi luar, IELTS schools, bimbel. Discovery: kelas, target negara, IELTS, budget. Anchor: biaya uni Indonesia 4 tahun."),
        (PROP_IMG, "Properti",
         "Agen residensial, developer, ruko. Discovery: area, budget, family size, financing. Anchor: rent vs buy 10 tahun."),
        (AUTO_IMG, "Otomotif",
         "Dealer mobil/motor, used car. Discovery: use case, family, financing, trade-in. Anchor: TCO 5 tahun vs Grab."),
        (SAAS_IMG, "SaaS / B2B",
         "Software tools, agencies. Discovery: team size, current stack, pain, DM. Anchor: labour cost / lost deals."),
    ]
    rows = []
    for i in range(0, len(industry_data), 2):
        left_data = industry_data[i]
        right_data = industry_data[i + 1] if i + 1 < len(industry_data) else None
        left = industry_card(*left_data)
        right = industry_card(*right_data) if right_data else Spacer(1, 1)
        rows.append([left, right])
    ind_table = Table(rows, colWidths=[CONTENT_W / 2 - 4, CONTENT_W / 2 - 4])
    ind_table.setStyle(TableStyle([
        ("LEFTPADDING", (0, 0), (-1, -1), 0),
        ("RIGHTPADDING", (0, 0), (-1, -1), 0),
        ("TOPPADDING", (0, 0), (-1, -1), 4),
        ("BOTTOMPADDING", (0, 0), (-1, -1), 4),
        ("VALIGN", (0, 0), (-1, -1), "TOP"),
    ]))
    story.append(ind_table)
    story.append(Spacer(1, 8))

    story.append(Paragraph(
        "Industri di luar 4 ini (kesehatan, fitness, hukum, F&B, fashion) → kami offer custom template "
        "dengan discovery + scripts + objection handlers, biaya custom build + monthly subscription standard.",
        style_small
    ))

    story.append(PageBreak())

    # === PAGE 6 — Tech & Safety =======================================
    story += section_eyebrow("05  ·  TECH STACK & SAFETY", "Stack tipis, multi-tenant aman.")

    # Stack table
    stack_rows = [
        ["Runtime", "Node.js 20+ ESM"],
        ["HTTP server", "Express 4 (long-running container)"],
        ["Database", "PostgreSQL (Railway managed)"],
        ["Text LLM", "DeepSeek (deepseek-chat) — OpenAI-compatible REST"],
        ["Vision LLM", "Gemini 2.5 Flash — native PDF + image support"],
        ["HTTP client", "Native fetch only — no axios, no SDKs"],
        ["Messaging", "WhatsApp Cloud API v21.0"],
        ["Hosting", "Railway (auto-deploy dari GitHub)"],
        ["Frontend", "Server-rendered HTML + Tailwind CDN + Alpine.js"],
        ["Auth", "JWT (HS256) + bcryptjs"],
    ]
    stack_table = Table(stack_rows, colWidths=[CONTENT_W * 0.30, CONTENT_W * 0.70])
    stack_table.setStyle(TableStyle([
        ("FONTNAME", (0, 0), (0, -1), "Helvetica-Bold"),
        ("FONTNAME", (1, 0), (1, -1), "Helvetica"),
        ("FONTSIZE", (0, 0), (-1, -1), 9.5),
        ("TEXTCOLOR", (0, 0), (0, -1), SLATE_900),
        ("TEXTCOLOR", (1, 0), (1, -1), SLATE_700),
        ("BACKGROUND", (0, 0), (-1, 0), SLATE_50),
        ("ROWBACKGROUNDS", (0, 0), (-1, -1), [white, SLATE_50]),
        ("LINEBELOW", (0, 0), (-1, -1), 0.3, SLATE_100),
        ("LEFTPADDING", (0, 0), (-1, -1), 10),
        ("RIGHTPADDING", (0, 0), (-1, -1), 10),
        ("TOPPADDING", (0, 0), (-1, -1), 8),
        ("BOTTOMPADDING", (0, 0), (-1, -1), 8),
        ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
    ]))
    story.append(stack_table)
    story.append(Spacer(1, 16))

    story.append(Paragraph("Multi-tenant safety guarantees", style_h2))
    safety_items = [
        ("AES-256-GCM token encryption", "WhatsApp tokens encrypted at rest. Decryption hanya di send-time. ENCRYPTION_KEY env var (32 bytes)."),
        ("tenant_id scoping on every query", "Setiap helper di lib/db.js wajib terima tenantId sebagai arg pertama. Cross-tenant leak = catastrophic, baked in by design."),
        ("Auto-redacting logger", "Logger otomatis redact key yang contains 'token', 'secret', 'password', 'api_key', 'authorization'."),
        ("5-second webhook response SLA", "Meta needs 200 OK dalam 5 detik. Kami return langsung, defer processing via setImmediate."),
    ]
    for title, body in safety_items:
        row = Table(
            [[Paragraph(f'<font color="{EMERALD_DARK.hexval()}"><b>•</b></font>', style_body),
              stack_full(
                  Paragraph(f'<b>{title}</b>', style_h3),
                  Paragraph(body, style_body),
              )]],
            colWidths=[16, CONTENT_W - 16]
        )
        row.setStyle(TableStyle([
            ("VALIGN", (0, 0), (-1, -1), "TOP"),
            ("LEFTPADDING", (0, 0), (-1, -1), 0),
            ("RIGHTPADDING", (0, 0), (-1, -1), 0),
            ("TOPPADDING", (0, 0), (-1, -1), 2),
            ("BOTTOMPADDING", (0, 0), (-1, -1), 6),
        ]))
        story.append(row)

    story.append(PageBreak())

    # === PAGE 7 — Business Model / Pricing ============================
    story += section_eyebrow("06  ·  BUSINESS MODEL", "Setup + subscription. Cancel kapan saja.")
    story.append(Paragraph(
        "Setup fee one-time menutupi onboarding session, WhatsApp Cloud API registration assistance, "
        "initial training, dan 2 minggu fine-tuning. Setelah itu subscription bulanan dengan margin tinggi.",
        style_lead
    ))
    story.append(Spacer(1, 14))

    story.append(three_col(
        pricing_card(
            "Setup", "Rp 2,5jt", " one-time", "Onboarding semua tenant",
            ["+Onboarding session 60 menit", "+WhatsApp setup assist", "+Initial knowledge pack", "+2 minggu fine-tuning", "+Go-live support"],
        ),
        pricing_card(
            "Basic", "Rp 199K", "/bulan", "SME yang baru mulai",
            ["+1 nomor WhatsApp", "+500 conversation/bulan", "+2 staff seat", "+4 industry template", "+Lead tracking", "-Vision OCR"],
        ),
        pricing_card(
            "Pro", "Rp 399K", "/bulan", "Bisnis yang lagi scale",
            ["+1 nomor WhatsApp", "+Unlimited conversation", "+10 staff seat", "+Vision OCR (foto+PDF)", "+Smart escalation", "+Sales script library", "+Priority support"],
            highlight=True
        ),
    ))
    story.append(Spacer(1, 18))

    story.append(Paragraph("Unit economics @ scale", style_h2))
    econ_rows = [
        ["Tenants @ Pro tier", "1", "10", "50"],
        ["Monthly subscription revenue", "Rp 399K", "Rp 3,99 jt", "Rp 19,95 jt"],
        ["Setup revenue (new tenants/mo)", "Rp 2,5 jt", "Rp 5 jt", "Rp 12,5 jt"],
        ["Infra cost (Railway + DB)", "~Rp 80K", "~Rp 150K", "~Rp 350K"],
        ["LLM cost (DeepSeek + Gemini)", "~Rp 50K", "~Rp 500K", "~Rp 2,5 jt"],
        ["Gross margin / bulan (recurring)", "~83%", "~84%", "~86%"],
    ]
    econ_table = Table(econ_rows, colWidths=[CONTENT_W * 0.40] + [CONTENT_W * 0.20] * 3)
    econ_table.setStyle(TableStyle([
        ("FONTNAME", (0, 0), (-1, 0), "Helvetica-Bold"),
        ("FONTNAME", (0, 1), (0, -1), "Helvetica-Bold"),
        ("FONTNAME", (1, 1), (-1, -1), "Helvetica"),
        ("FONTSIZE", (0, 0), (-1, -1), 9.5),
        ("BACKGROUND", (0, 0), (-1, 0), SLATE_900),
        ("TEXTCOLOR", (0, 0), (-1, 0), white),
        ("TEXTCOLOR", (0, 1), (0, -1), SLATE_900),
        ("TEXTCOLOR", (1, 1), (-1, -1), SLATE_700),
        ("ROWBACKGROUNDS", (0, 1), (-1, -1), [white, SLATE_50]),
        ("BACKGROUND", (0, -1), (-1, -1), EMERALD_SOFT),
        ("TEXTCOLOR", (0, -1), (-1, -1), EMERALD_DARK),
        ("FONTNAME", (0, -1), (-1, -1), "Helvetica-Bold"),
        ("LEFTPADDING", (0, 0), (-1, -1), 10),
        ("RIGHTPADDING", (0, 0), (-1, -1), 10),
        ("TOPPADDING", (0, 0), (-1, -1), 9),
        ("BOTTOMPADDING", (0, 0), (-1, -1), 9),
        ("ALIGN", (1, 0), (-1, -1), "RIGHT"),
    ]))
    story.append(econ_table)
    story.append(Spacer(1, 8))
    story.append(Paragraph(
        "Catatan: estimasi konservatif. DeepSeek &amp; Gemini bisa di-cache untuk turunkan LLM cost ~30-40%. "
        "Annual billing diskon 17% (2 bulan gratis) untuk improve retention.",
        style_small
    ))

    story.append(PageBreak())

    # === PAGE 8 — Roadmap =============================================
    story += section_eyebrow("07  ·  ROADMAP", "Yang sudah jalan vs yang berikutnya.")

    def status_pill(text, color):
        return f'<font name="Helvetica-Bold" size="7" color="{color.hexval()}">[{text}]</font>'

    story.append(Paragraph("V1 (SHIPPED) — sudah live di production", style_h2))
    shipped = [
        "Multi-tenant Express app dengan webhook routing by phone_number_id",
        "AES-256-GCM tenant token encryption + LRU tenant cache",
        "DeepSeek text + Gemini 2.5 Flash vision two-pass pipeline",
        "7-stage sales arc detection + universal philosophy block",
        "4 industry templates (Education, Property, Automotive, SaaS)",
        "Admin dashboard: tenant CRUD, message viewer, demo request inbox",
        "Landing page dengan FLUX-generated imagery + rotating chat carousel",
        "Full docs: ONBOARDING, INDUSTRY_TEMPLATES, WHATSAPP_SETUP, DEPLOYMENT, DEVELOPMENT",
    ]
    for item in shipped:
        story.append(Paragraph(
            f'{status_pill("DONE", EMERALD_DARK)} &nbsp; {item}',
            style_body
        ))
    story.append(Spacer(1, 12))

    story.append(Paragraph("V2 (NEXT 3 MONTHS)", style_h2))
    next_items = [
        ("Self-serve signup flow", "Tenant bisa onboard sendiri lewat web form, bayar via Midtrans, langsung jalan. Tidak perlu manual onboarding call."),
        ("Midtrans payment integration", "Setup fee + subscription recurring otomatis. Invoice + payment history di admin."),
        ("Tenant analytics dashboard", "Tenant lihat sendiri: jumlah lead, conversion rate per stage, response time. Bukan cuma admin yang lihat."),
        ("Template editor UI", "Tenant edit knowledge pack + scripts langsung di browser tanpa lewat admin."),
        ("More industry templates", "Healthcare, F&B, fitness, fashion, legal services. 3 templates per bulan."),
    ]
    for title, body in next_items:
        story.append(Paragraph(
            f'{status_pill("Q1-Q2 2026", AMBER)} &nbsp; <b>{title}</b> — {body}',
            style_body
        ))
    story.append(Spacer(1, 12))

    story.append(Paragraph("V3 (6-12 MONTHS)", style_h2))
    future_items = [
        ("Voice notes (Whisper integration)", "Customer kirim voice note, AI transcribe + jawab."),
        ("Multi-language tenant support", "Per-tenant: ID + EN + JV (Jawa) + MS (Malaysia)."),
        ("Agency mode", "1 agency manage banyak tenant + revenue share program."),
        ("CRM integrations", "Sync ke HubSpot, Mekari, Jurnal otomatis."),
        ("White-label resell", "Partner bisa rebrand jadi produk mereka sendiri dengan revenue share."),
    ]
    for title, body in future_items:
        story.append(Paragraph(
            f'{status_pill("H2 2026+", ROSE)} &nbsp; <b>{title}</b> — {body}',
            style_body
        ))

    story.append(PageBreak())

    # === PAGE 9 — Closing =============================================
    story += section_eyebrow("08  ·  WHY NOW · WHY US", "Timing tepat. Tim yang tepat.")
    story.append(Spacer(1, 4))

    story.append(Paragraph("Kenapa sekarang", style_h2))
    why_now = [
        ("WhatsApp Cloud API maturity",
         "Sejak 2023 Meta buka official API ke SME. Sebelumnya cuma enterprise yang afford. Sekarang bisa di-self-serve."),
        ("LLM cost collapse",
         "DeepSeek $0.27/M tokens. Setahun lalu masih $5+/M (GPT-4). Operasi bot untuk SME baru jadi unit economics yang sehat sekarang."),
        ("SME Indonesia digital adoption",
         "70% SME Indonesia sudah pakai WhatsApp Business app. Mereka butuh upgrade tapi tidak ada solusi yang cocok."),
        ("Belum ada player kuat di Indonesia",
         "Kompetitor di USA (Twilio AI, Smartloop) terlalu mahal + nggak ngerti konteks lokal. Generic chatbot Indonesia tidak punya AI muscle."),
    ]
    for title, body in why_now:
        story.append(Paragraph(f"<b>{title}</b> — {body}", style_body))
    story.append(Spacer(1, 10))

    story.append(Paragraph("Kenapa kami", style_h2))
    why_us = [
        ("Track record produk yang terbukti jalan",
         "SpecTa Education AI sudah live, handle real customer di WhatsApp, melayani konsultasi pendidikan. Halo Syntia adalah generalisasi arsitektur yang sudah battle-tested."),
        ("Domain expertise sales + tech",
         "Hadi sebagai founder punya pengalaman langsung handle sales counsellor di education vertical. Bukan tech founder yang baru belajar sales — sales practitioner yang built the tech."),
        ("Lean tech stack, fast iteration",
         "Plain Node.js + Postgres, no frameworks bloat. Tim 1-2 engineer bisa ship feature per minggu. Tidak butuh investment besar untuk scale ke 100 tenant pertama."),
        ("Indonesian-first by design",
         "Bukan US product yang di-localize. Sales arc + objection handlers + anchor strategies semuanya designed dari pengalaman pasar Indonesia."),
    ]
    for title, body in why_us:
        story.append(Paragraph(f"<b>{title}</b> — {body}", style_body))
    story.append(Spacer(1, 20))

    # Closing CTA
    cta_rows = [
        [Paragraph(
            '<font color="white" size="16"><b>Apa yang dibutuhkan dari partner?</b></font>',
            ParagraphStyle("cta_h", fontName="Helvetica-Bold", fontSize=16, leading=20, textColor=white)
        )],
        [Paragraph(
            '<font color="#cbd5e1" size="10">'
            'Pilih satu (atau lebih) dari berikut: <b>(a)</b> capital injection untuk acquire 50 tenant pertama '
            '<b>(b)</b> distribusi / network ke SME Indonesia '
            '<b>(c)</b> ops support untuk onboarding manual tenant '
            '<b>(d)</b> revenue share partnership model.'
            '</font>',
            ParagraphStyle("cta_b", fontName="Helvetica", fontSize=10, leading=14, textColor=HexColor("#cbd5e1"))
        )],
        [Spacer(1, 4)],
        [Paragraph(
            '<font color="#10b981" size="9"><b>NEXT STEP:</b></font> '
            '<font color="white" size="9">15 menit call untuk diskusi shape kerja sama. '
            'Lihat platform live di <font color="#10b981"><b>halo.syntegra.co.id</b></font></font>',
            ParagraphStyle("cta_f", fontName="Helvetica", fontSize=10, leading=14, textColor=white)
        )],
    ]
    cta_table = Table(cta_rows, colWidths=[CONTENT_W])
    cta_table.setStyle(TableStyle([
        ("BACKGROUND", (0, 0), (-1, -1), SLATE_900),
        ("LEFTPADDING", (0, 0), (-1, -1), 20),
        ("RIGHTPADDING", (0, 0), (-1, -1), 20),
        ("TOPPADDING", (0, 0), (-1, -1), 14),
        ("BOTTOMPADDING", (0, 0), (-1, -1), 14),
        ("LINEBEFORE", (0, 0), (0, -1), 4, EMERALD),
    ]))
    story.append(cta_table)
    story.append(Spacer(1, 14))
    story.append(Paragraph(
        "Konfidensial. Distribusi terbatas. Jangan dishare publik tanpa persetujuan Syntegra.",
        style_small
    ))

    doc.build(story)
    print(f"[OK] Built: {OUT_PATH}")
    print(f"     Size:  {OUT_PATH.stat().st_size / 1024:.1f} KB")


if __name__ == "__main__":
    build()
