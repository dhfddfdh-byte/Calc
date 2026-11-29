"""Mirror the owner's published spreadsheet to the Calc backup branch."""
import argparse
import csv
from datetime import datetime
import io
from pathlib import Path
import re
from urllib.request import urlopen

ROOT = Path(__file__).resolve().parents[1]
MAX_BYTES = 16_000_000
CATALOG_FIELDS = {
    'n', 'd', 'nd', 'md', 'f', 'v', 'f_v', 'r_v', 'fr_v', 'n_v', 'n_f_v',
    'n_r_v', 'nfr_v', 'm_v', 'm_f_v', 'm_r_v', 'mfr_v', 'nfr_f', 'mfr_f',
    'categories', 'value trend', 'demand trend', 'catalog_updated_at',
    'elve_d', 'elve_nd', 'elve_md',
}


def normalize_csv(raw, feed):
    reader = csv.DictReader(io.StringIO(raw))
    fields = [name.strip().lower() for name in (reader.fieldnames or [])]
    reader.fieldnames = fields
    if feed == 'master':
        required = {'n', 'v', 'd'}
        output_fields = [field for field in fields if field in CATALOG_FIELDS]
        rows = [row for row in reader if (row.get('n') or '').strip()]
        if len({row['n'].strip() for row in rows}) != len(rows):
            raise ValueError('Duplicate catalog entries')
        value_count = sum(positive(row.get('v')) for row in rows)
        demand_count = sum(any(positive(row.get(key)) for key in ('d','nd','md')) for row in rows)
        if min(value_count, demand_count) < 100:
            raise ValueError('Incomplete catalog metrics')
        latest = max((row.get('catalog_updated_at') or '' for row in rows), default='')
        size = (len(rows), value_count, demand_count)
    else:
        required = {'timestamp', 'pet name'}
        output_fields = [field for field in fields if field not in ('provider_event_id','provider_origin')]
        rows = [row for row in reader if row.get('timestamp') and row.get('pet name')
                and row.get('provider_source') != 'amvgg']
        latest = max((date_key(row['timestamp']) for row in rows), default='')
        size = (len(rows),)
    if not required <= set(fields) or len(rows) < 100:
        raise ValueError('Incomplete '+feed+' export')
    buffer = io.StringIO()
    writer = csv.DictWriter(buffer, output_fields, extrasaction='ignore', lineterminator='\n')
    writer.writeheader()
    writer.writerows(rows)
    return buffer.getvalue(), size, latest


def positive(value):
    try:
        return float(value or 0) > 0
    except ValueError:
        return False


def date_key(value):
    try:
        return datetime.fromisoformat(value.replace('Z','+00:00')).date().isoformat()
    except ValueError:
        try:
            return datetime.strptime(value,'%m/%d/%Y').date().isoformat()
        except ValueError:
            return ''


def refresh(destination):
    source = (ROOT/'index.html').read_text(encoding='utf-8')
    destination.mkdir(parents=True, exist_ok=True)
    for feed in ('master','history'):
        target = destination/(feed+'.csv')
        try:
            url = re.search(feed.upper()+r"_CSV_URL = '(https://docs\.google\.com/[^']+)'",source).group(1)
            with urlopen(url,timeout=25) as response:
                body = response.read(MAX_BYTES+1)
            if len(body)>MAX_BYTES:
                raise ValueError('Export exceeds size limit')
            text, size, latest = normalize_csv(body.decode('utf-8-sig'),feed)
            if target.exists():
                old_text,old_size,old_latest = normalize_csv(target.read_text(encoding='utf-8'),feed)
                if (old_latest and latest < old_latest) or any(new<previous*.8 for new,previous in zip(size,old_size)):
                    raise ValueError('Export is older or incomplete')
                if old_text == text:
                    print(feed+' unchanged')
                    continue
            pending = target.with_suffix('.tmp')
            pending.write_text(text,encoding='utf-8')
            pending.replace(target)
            print(f'{feed} saved ({size[0]:,} rows)')
        except (OSError, ValueError) as error:
            print(f'{feed} retained ({error})')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('destination',type=Path)
    refresh(parser.parse_args().destination)
