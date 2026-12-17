import { zipSync, strToU8 } from 'fflate';
import CFB from 'cfb';

export const docx = Buffer.from(
  zipSync({
    'word/document.xml': strToU8(
      '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body><w:p><w:hyperlink r:id="rId1"><w:r><w:t>Scarf</w:t></w:r></w:hyperlink></w:p></w:body></w:document>',
    ),
    'word/_rels/document.xml.rels': strToU8(
      '<Relationships><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="https://example.com/scarf"/></Relationships>',
    ),
  }),
);
export function doc() {
  const archive = CFB.utils.cfb_new();
  const word = Buffer.alloc(1024),
    table = Buffer.alloc(21);
  word.writeUInt16LE(0xa5ec);
  word.writeUInt32LE(5, 76);
  word.write('Scarf', 512, 'utf16le');
  table[0] = 2;
  table.writeUInt32LE(16, 1);
  table.writeUInt32LE(5, 9);
  table.writeUInt32LE(512, 15);
  CFB.utils.cfb_add(archive, 'WordDocument', word);
  CFB.utils.cfb_add(archive, '0Table', table);
  return CFB.write(archive, { type: 'buffer' });
}
export function pdf() {
  const content = 'BT /F1 14 Tf 30 200 Td (Scarf) Tj ET';
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 300] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R /Annots [6 0 R] >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    '<< /Length ' + content.length + ' >>\nstream\n' + content + '\nendstream',
    '<< /Type /Annot /Subtype /Link /Rect [30 198 75 214] /A << /S /URI /URI (https://example.com/scarf) >> >>',
  ];
  let data = '%PDF-1.4\n',
    xref = 'xref\n0 7\n0000000000 65535 f \n';
  objects.forEach((obj, i) => {
    xref += String(data.length).padStart(10, '0') + ' 00000 n \n';
    data += i + 1 + ' 0 obj\n' + obj + '\nendobj\n';
  });
  return Buffer.from(
    data +
      xref +
      'trailer\n<< /Root 1 0 R /Size 7 >>\nstartxref\n' +
      data.length +
      '\n%%EOF',
  );
}
