"""
Vyplnění CAG šablony daty ze zakázky FLODO.
Vstup: JSON z argv[1] nebo stdin
Výstup: Excel soubor, cesta na stdout
"""
import sys, json, os, copy
from openpyxl import load_workbook

def sc(ws, col_letter, row, value):
    """Bezpečné nastavení hodnoty — ignoruje merged cells (píše jen do top-left)."""
    try:
        cell = ws[f'{col_letter}{row}']
        if hasattr(cell, 'value'):
            cell.value = value
    except:
        pass

def vyplnCAGSablonu(offer_data, sablona_path, output_path):
    wb = load_workbook(sablona_path)
    ws = wb.active

    firm = offer_data.get('firm', {})
    cd   = offer_data.get('custDetail', {})
    rows = offer_data.get('rows', [])

    # ── ZÁHLAVÍ ─────────────────────────────────────────────
    sc(ws, 'P', 2, offer_data.get('offernum', ''))    # Číslo objednávky (P2:Q2 merged → P)
    sc(ws, 'V', 2, offer_data.get('date', ''))         # Datum (V2:W2 merged → V)

    # Objednatel
    sc(ws, 'P', 5, offer_data.get('customer', ''))     # Firma zákazníka
    sc(ws, 'R', 5, cd.get('ico', ''))                  # IČO zákazníka
    sc(ws, 'T', 5, cd.get('addr', ''))                 # Adresa zákazníka
    sc(ws, 'P', 7, offer_data.get('_misto', ''))       # Místo dodání
    sc(ws, 'R', 7, cd.get('tel', ''))                  # Tel zákazníka
    sc(ws, 'T', 7, cd.get('email', ''))                # Email zákazníka

    # ── SEKCE 1: DVEŘE (řádky 12-27) ────────────────────────
    for i, row in enumerate(rows[:16]):
        r = 12 + i
        sc(ws, 'B', r, row.get('num', i+1))
        sc(ws, 'C', r, row.get('nazev', ''))
        sc(ws, 'D', r, row.get('series', ''))           # D:E merged → D
        sc(ws, 'F', r, row.get('submodel', ''))
        sirka = row.get('sirka', '')
        vyska = row.get('vyska', '')
        sc(ws, 'G', r, f"{sirka}/{vyska}" if sirka and vyska else '')
        sc(ws, 'H', r, row.get('strana', ''))
        sc(ws, 'I', r, row.get('surface', ''))          # I:J merged → I
        sc(ws, 'K', r, row.get('vypln', ''))            # K:L merged → K
        sc(ws, 'M', r, row.get('hranaTyp', ''))         # M:N merged → M
        sc(ws, 'O', r, row.get('listaTyp', ''))
        sc(ws, 'P', r, row.get('skloTyp', ''))
        sc(ws, 'Q', r, row.get('zamek', ''))
        sc(ws, 'R', r, row.get('rozteč', ''))
        sc(ws, 'S', r, row.get('pant', {}).get('typ', ''))
        sc(ws, 'T', r, row.get('qty', 1))
        sc(ws, 'U', r, row.get('poznamka', ''))         # U:W merged → U

    # ── SEKCE 2: ZÁRUBNĚ (řádky 30-45) ──────────────────────
    for i, row in enumerate(rows[:16]):
        r = 30 + i
        z = row.get('z', {})
        pozar = row.get('pozar', False)
        reverz = 'reverz' in str(row.get('strana', '')).lower()
        if pozar:
            zarDruh = 'bezfalcová'
        elif reverz:
            zarDruh = 'reverzní'
        else:
            zarDruh = 'falcová'

        sc(ws, 'B', r, row.get('num', i+1))
        sc(ws, 'C', r, row.get('nazev', ''))
        sc(ws, 'D', r, f"1kř. {zarDruh}")               # D:F merged → D
        sirka = row.get('sirka', '')
        vyska = row.get('vyska', '')
        sc(ws, 'G', r, f"{sirka}/{vyska}" if sirka and vyska else '')
        sc(ws, 'H', r, z.get('typ', ''))
        sc(ws, 'I', r, z.get('povrch', row.get('surface', '')))  # I:J → I
        sc(ws, 'K', r, row.get('spoj', 'na pokos'))     # K:L → K
        sc(ws, 'M', r, row.get('sirkObl', ''))          # M:O → M
        sc(ws, 'P', r, '')                               # Tloušťka příčky
        sc(ws, 'Q', r, zarDruh)
        sc(ws, 'T', r, row.get('qty', 1))
        sc(ws, 'U', r, row.get('poznamka', ''))         # U:W → U

    # ── SEKCE 3: KOVÁNÍ (řádky 49-64) ───────────────────────
    for i, row in enumerate(rows[:16]):
        r = 49 + i
        sc(ws, 'B', r, row.get('num', i+1))
        sc(ws, 'C', r, row.get('nazev', ''))
        sc(ws, 'D', r, 'MP / BA')
        sc(ws, 'E', r, row.get('kovaniNazev', ''))      # E:F merged → E
        sc(ws, 'H', r, row.get('zamek', ''))
        sc(ws, 'I', r, row.get('kovaniPovrch', ''))
        sc(ws, 'J', r, row.get('rozteč', ''))
        sc(ws, 'K', r, row.get('qty', 1))

    # ── Montáž ───────────────────────────────────────────────
    has_montaz = any(r.get('montazOn') for r in rows)
    sc(ws, 'K', 68, 'ANO' if has_montaz else 'NE')

    wb.save(output_path)
    return output_path

if __name__ == '__main__':
    # Vstup: JSON soubor jako první argument, výstupní cesta jako druhý
    if len(sys.argv) < 3:
        print("Použití: python3 vyplnCAG.py <input.json> <output.xlsx>", file=sys.stderr)
        sys.exit(1)

    sablona = os.environ.get('SABLONA_PATH', os.path.join(os.path.dirname(os.path.abspath(__file__)), 'formular_cag_sablona.xlsx'))

    with open(sys.argv[1], 'r', encoding='utf-8') as f:
        offer_data = json.load(f)

    output_path = sys.argv[2]
    result = vyplnCAGSablonu(offer_data, sablona, output_path)
    print(result)
