import { getProjectRoot } from '@/lib/db/base';
import path from 'path';

export async function getFilePageCount(projectId, fileList) {
  const projectRoot = await getProjectRoot();
  let totalPages = 0;
  for (const file of fileList) {
    if (file.fileName.endsWith('.pdf')) {
      const filePath = path.join(projectRoot, projectId, 'files', file.fileName);
      try {
        // The import belongs inside the try. pdf2md-js pulls in a native image
        // stack, and when that failed to load the rejection escaped this
        // function and took the whole file-processing task down with it - so
        // uploading a PDF ended with no markdown, no chunks, and a task that
        // read as simply finished. A page count only sizes the progress bar;
        // not having one is no reason to abandon the document.
        const { getPageNum } = await import('pdf2md-js');
        const pageCount = await getPageNum(filePath);
        totalPages += pageCount;
        file.pageCount = pageCount;
      } catch (error) {
        console.error(`Failed to get page count for ${file.fileName}:`, error);
        // Count it as a single page so progress still advances and the file is
        // still converted and split.
        totalPages += 1;
        file.pageCount = 1;
      }
    } else {
      totalPages += 1;
      file.pageCount = 1;
    }
  }
  console.log(`Total pages to process: ${totalPages}`);
  return totalPages;
}
