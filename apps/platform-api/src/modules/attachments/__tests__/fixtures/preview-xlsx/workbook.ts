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

// Append the ZIP64 directory trailer to a small classic ZIP without modifying its entries.
export function withZip64Directory(zip: Buffer): Buffer {
  const endOffset = zip.length - 22;
  const end = Buffer.from(zip.subarray(endOffset));
  const record = Buffer.alloc(56);
  record.writeUInt32LE(0x06064b50);
  record.writeBigUInt64LE(44n, 4);
  record.writeUInt16LE(45, 12);
  record.writeUInt16LE(45, 14);
  const count = BigInt(end.readUInt16LE(10));
  record.writeBigUInt64LE(count, 24);
  record.writeBigUInt64LE(count, 32);
  record.writeBigUInt64LE(BigInt(end.readUInt32LE(12)), 40);
  record.writeBigUInt64LE(BigInt(end.readUInt32LE(16)), 48);
  const locator = Buffer.alloc(20);
  locator.writeUInt32LE(0x07064b50);
  locator.writeBigUInt64LE(BigInt(endOffset), 8);
  locator.writeUInt32LE(1, 16);
  end.fill(0xff, 8, 20);
  return Buffer.concat([zip.subarray(0, endOffset), record, locator, end]);
}

// The outer STORE entry contains the valid local records of the inner ZIP.
// Both sets of directory records name real local headers, but their spans overlap.
export async function overlappingZip(inner: Buffer): Promise<Buffer> {
  const outerName = 'outer';
  const outer = await new JSZip().file(outerName, inner)
    .generateAsync({ type: 'nodebuffer', compression: 'STORE' });
  const innerEnd = inner.length - 22;
  const outerEnd = outer.length - 22;
  const innerCentral = Buffer.from(inner.subarray(inner.readUInt32LE(innerEnd + 16), innerEnd));
  const outerCentral = outer.readUInt32LE(outerEnd + 16);
  for (let i = 0; i < innerCentral.length; i += 46 + innerCentral.readUInt16LE(i + 28) + innerCentral.readUInt16LE(i + 30) + innerCentral.readUInt16LE(i + 32)) {
    innerCentral.writeUInt32LE(innerCentral.readUInt32LE(i + 42) + 30 + outerName.length, i + 42);
  }
  const end = Buffer.from(outer.subarray(outerEnd));
  const count = inner.readUInt16LE(innerEnd + 10) + 1;
  end.writeUInt16LE(count, 8);
  end.writeUInt16LE(count, 10);
  end.writeUInt32LE(outerEnd - outerCentral + innerCentral.length, 12);
  return Buffer.concat([outer.subarray(0, outerEnd), innerCentral, end]);
}
