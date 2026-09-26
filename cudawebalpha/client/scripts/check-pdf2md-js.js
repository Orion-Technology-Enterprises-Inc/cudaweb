#!/usr/bin/env node
/**
 * Verify pdf2md-js is installed and its API works.
 * Usage: node scripts/check-pdf2md-js.js [path/to/sample.pdf]
 * Without a path, only checks that the module loads and exports exist.
 */

const path = require('path');

async function main() {
  const pdfPath = process.argv[2];

  console.log('Checking pdf2md-js...\n');

  // 1. Module load and exports
  let mod;
  try {
    mod = await import('pdf2md-js');
  } catch (err) {
    console.error('FAIL: Could not load pdf2md-js:', err.message);
    process.exit(1);
  }
  console.log('OK: pdf2md-js module loaded');

  const hasGetPageNum = typeof mod?.getPageNum === 'function';
  const hasParsePdf = typeof mod?.parsePdf === 'function';
  if (!hasGetPageNum) {
    console.error('FAIL: getPageNum is not exported or not a function');
    process.exit(1);
  }
  if (!hasParsePdf) {
    console.error('FAIL: parsePdf is not exported or not a function');
    process.exit(1);
  }
  console.log('OK: getPageNum and parsePdf are available\n');

  // 2. Optional: test getPageNum with a real PDF
  if (pdfPath) {
    const fs = require('fs');
    const resolved = path.resolve(pdfPath);
    if (!fs.existsSync(resolved)) {
      console.error('FAIL: File not found:', resolved);
      process.exit(1);
    }
    try {
      const pageCount = await mod.getPageNum(resolved);
      console.log('OK: getPageNum("%s") => %d page(s)', path.basename(resolved), pageCount);
    } catch (err) {
      console.error('FAIL: getPageNum threw:', err.message);
      process.exit(1);
    }
  } else {
    console.log('Tip: Pass a PDF path to test getPageNum: node scripts/check-pdf2md-js.js path/to/file.pdf');
  }

  console.log('\npdf2md-js check passed.');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
