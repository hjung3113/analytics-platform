import JSZip from 'jszip';

const SPREADSHEET_NS = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const OFFICE_RELS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const PACKAGE_RELS = 'http://schemas.openxmlformats.org/package/2006/relationships';

export function sheet(rows: string): string {
  return `<worksheet xmlns="${SPREADSHEET_NS}"><sheetData>${rows}</sheetData></worksheet>`;
}

export function workbookZip(names: string[], options?: { shared: boolean }): JSZip {
  const zip = new JSZip();
  zip.file('xl/workbook.xml', `<workbook xmlns="${SPREADSHEET_NS}" xmlns:r="${OFFICE_RELS}"><sheets>${names.map((name, i) => `<sheet name="${name}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets></workbook>`);
  zip.file('xl/_rels/workbook.xml.rels', `<Relationships xmlns="${PACKAGE_RELS}">${names.map((_name, i) => `<Relationship Id="rId${i + 1}" Type="${OFFICE_RELS}/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('')}${options?.shared ? `<Relationship Id="strings" Type="${OFFICE_RELS}/sharedStrings" Target="sharedStrings.xml"/>` : ''}</Relationships>`);
  return zip;
}

export function sharedStrings(text: string): string {
  return `<sst xmlns="${SPREADSHEET_NS}">${text}</sst>`;
}

export function zipBytes(zip: JSZip): Promise<Buffer> {
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}
