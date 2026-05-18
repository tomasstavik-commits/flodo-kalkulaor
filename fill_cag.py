#!/usr/bin/env python3
import sys, json, shutil
from openpyxl import load_workbook
from datetime import datetime

def safe_write(ws, cell_ref, value):
    cell = ws[cell_ref]
    for mr in ws.merged_cells.ranges:
        if cell.coordinate in mr:
            ws.cell(mr.min_row, mr.min_col).value = value
            return
    cell.value = value

def fill_cag(data_json_path, output_path, template_path):
    with open(data_json_path, 'r', encoding='utf-8') as f:
        d = json.load(f)

    shutil.copy(template_path, output_path)
    wb = load_workbook(output_path)
    ws = wb['VO formulář objednávky']

    zamek_map = {'BB': 'OZ', 'WC': 'WC', 'PZ': 'FAB'}
    uprava_map = {
        'none':    '1kř.otočné falcové do FABI',
        'bezfalc': '1kř.otočné bezfalcové do FABI',
        'reverz':  '1kř.otočné reverzní do FABI 45mm',
    }
    falc_map = {'none': 'falcová', 'bezfalc': 'bezfalcová', 'reverz': 'reverzní'}

    # HLAVIČKA
    safe_write(ws, 'N2', d.get('offernum', ''))
    safe_write(ws, 'S2', d.get('poznamka', ''))
    safe_write(ws, 'V2', d.get('date', datetime.now().strftime('%d.%m.%Y')))
    safe_write(ws, 'P5', d.get('customer', ''))
    safe_write(ws, 'R4', d.get('ico', ''))
    safe_write(ws, 'T4', d.get('adresa', ''))
    safe_write(ws, 'P7', d.get('adresa_dodani', d.get('adresa', '')))
    safe_write(ws, 'R7', d.get('kontakt', ''))

    rows_data = d.get('rows', [])

    # DVEŘE řádky 12-27
    for i, r in enumerate(rows_data[:16]):
        row = 12 + i
        ws.cell(row, 3).value = r.get('nazev', '')
        serie = r.get('series', '')
        sub   = r.get('submodel', '')
        ws.cell(row, 4).value = (serie + ' ' + sub).strip()
        s, v, st = r.get('sirka',''), r.get('vyska',''), r.get('strana','')
        ws.cell(row, 7).value = (f"{s}/{v}" + (f" {st}" if st else '')).strip() if s and v else ''
        ws.cell(row, 8).value = uprava_map.get(r.get('uprava','none'), '')
        surface = r.get('surface', '')
        dekor   = r.get('dekor', '')
        ws.cell(row, 9).value = (surface + ' ' + dekor).strip() if dekor else surface
        ws.cell(row, 11).value = r.get('vypln', '')
        ws.cell(row, 17).value = zamek_map.get(r.get('zamek','BB'), 'OZ')
        ws.cell(row, 20).value = r.get('qty', 1)
        note = r.get('poznamka', '')
        if r.get('pozar'):
            note = ('EI30 protipožární. ' + note).strip()
        ws.cell(row, 21).value = note

    # ZÁRUBEŇ řádky 30-45
    for i, r in enumerate(rows_data[:16]):
        row = 30 + i
        z = r.get('z', {})
        if not z.get('open'):
            continue
        ws.cell(row, 3).value = r.get('nazev', '')
        uprava = r.get('uprava', 'none')
        ws.cell(row, 4).value = {
            'none':    'pro_1kř_otočné_falcové_dv.',
            'bezfalc': 'pro_1kř_otočné_bezfalcové_dv.',
            'reverz':  'pro_1kř_otočné_reverzní_dv.',
        }.get(uprava, 'pro_1kř_otočné_falcové_dv.')
        s, v, st = r.get('sirka',''), r.get('vyska',''), r.get('strana','')
        ws.cell(row, 7).value = (f"{s}/{v}" + (f" {st}" if st else '')).strip() if s and v else ''
        ws.cell(row, 8).value = z.get('typ', '')
        ws.cell(row, 9).value = z.get('povrch', '')
        ws.cell(row, 13).value = z.get('cm', '')
        ws.cell(row, 17).value = falc_map.get(uprava, 'falcová')
        ws.cell(row, 20).value = z.get('qty', 1)
        ws.cell(row, 21).value = r.get('poznamka', '')

    # MONTÁŽ
    has_montaz = any(r.get('montazOn') for r in rows_data)
    safe_write(ws, 'K68', 'ANO' if has_montaz else 'NE')

    wb.save(output_path)

if __name__ == '__main__':
    fill_cag(sys.argv[1], sys.argv[2], sys.argv[3])
    print('OK')
