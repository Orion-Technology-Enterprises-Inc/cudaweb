import { createHash } from 'crypto';
import { createReadStream } from 'fs';
import fs from 'fs-extra';

// `sharp` and `@hyzyla/pdfium` are loaded on demand, not at module scope.
//
// Both are native. `sharp` needs a platform binary (@img/sharp-win32-x64 and
// its libvips DLLs) that has to survive packaging, and when it does not, the
// require throws:
//
//     Could not load the "sharp" module using the win32-x64 runtime
//
// Imported at the top of this file, that throw took the whole module down -
// and with it every route that imports anything from here. `getFileMD5` is
// two lines of crypto and needs neither library, yet a missing image codec
// meant `POST /api/projects/{id}/files` never reached its handler at all:
// Next.js served its HTML error page instead, so document upload failed with
//
//     Unexpected token '<', "<!DOCTYPE "... is not valid JSON
//
// which names neither sharp nor the route. The same fault hit GET files,
// split and tasks. Deferring the require confines an image-stack problem to
// the one function that renders images.
let _sharp = null;
let _pdfium = null;

function loadSharp() {
  if (_sharp) return _sharp;
  try {
    _sharp = require('sharp');
  } catch (error) {
    throw new Error(
      `Image rendering is unavailable: the sharp module failed to load (${error.message}). ` +
        'PDF-to-image conversion needs it; text extraction and file upload do not.'
    );
  }
  return _sharp;
}

function loadPdfium() {
  if (_pdfium) return _pdfium;
  try {
    _pdfium = require('@hyzyla/pdfium').PDFiumLibrary;
  } catch (error) {
    throw new Error(
      `PDF rendering is unavailable: the pdfium module failed to load (${error.message}).`
    );
  }
  return _pdfium;
}

export async function getFileMD5(filePath) {
  return new Promise((resolve, reject) => {
    const hash = createHash('md5');
    const stream = createReadStream(filePath);

    stream.on('data', chunk => hash.update(chunk));
    stream.on('end', () => resolve(hash.digest('hex')));
    stream.on('error', reject);
  });
}

export function filterDomainTree(tree = []) {
  for (let i = 0; i < tree.length; i++) {
    const { child } = tree[i];
    delete tree[i].id;
    delete tree[i].projectId;
    delete tree[i].parentId;
    delete tree[i].questionCount;
    filterDomainTree(child);
  }
  return tree;
}

async function renderFunction(options) {
  const sharp = loadSharp();
  return await sharp(options.data, {
    raw: {
      width: options.width,
      height: options.height,
      channels: 4
    }
  })
    .png()
    .toBuffer();
}

export const savePdfAsImages = async (pdfData, outputDir, scale = 3) => {
  // 确保输出目录存在
  await fs.ensureDir(outputDir);

  // 获取PDF文件名（不含扩展名）作为前缀
  let fileNamePrefix = 'document';
  if (typeof pdfData === 'string') {
    const path = require('path');
    fileNamePrefix = path.basename(pdfData, path.extname(pdfData));
  }

  // 如果pdfData是字符串，则当作路径处理
  let data;
  if (typeof pdfData === 'string') {
    data = new Uint8Array(await fs.readFile(pdfData));
  } else {
    data = new Uint8Array(pdfData);
  }

  // 加载PDF文档
  const PDFiumLibrary = loadPdfium();
  const library = await PDFiumLibrary.init();
  const document = await library.loadDocument(data);
  const numPages = document.getPageCount();

  console.log(`PDF文档共 ${numPages} 页，开始生成截图...`);

  // 存储生成的图像文件路径
  const imagePaths = [];

  // 处理每一页
  for (const page of document.pages()) {
    const pageIndex = page.number + 1;
    console.log(`生成第 ${pageIndex} 页截图...`);

    // 将PDF页面渲染为PNG图片
    const image = await page.render({
      scale: scale,
      render: renderFunction
    });

    // 生成文件名和路径，使用PDF文件名作为前缀
    const fileName = `${fileNamePrefix}-${pageIndex.toString().padStart(4, '0')}.png`;
    const filePath = `${outputDir}/${fileName}`;

    // 保存图片到文件
    await fs.writeFile(filePath, Buffer.from(image.data));
    imagePaths.push(filePath);
  }

  document.destroy();
  library.destroy();

  console.log(`PDF截图完成，共生成 ${imagePaths.length} 张图片`);
  return imagePaths;
};
