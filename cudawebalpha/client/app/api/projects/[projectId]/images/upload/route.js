import { NextResponse } from 'next/server';
import { getProjectPath } from '@/lib/db/base';
import { importImagesFromDirectories } from '@/lib/services/images';
import fs from 'fs/promises';
import path from 'path';

export const dynamic = 'force-dynamic';

// Formats the importer can register. Kept in step with the list zip-import
// accepts, so a picture behaves the same whether it arrives loose or zipped.
const IMAGE_EXTENSIONS = ['.jpg', '.jpeg', '.png', '.gif', '.bmp', '.webp'];

/**
 * Import image files uploaded directly.
 *
 * Until now images could only reach a project inside a ZIP or by being
 * rendered out of a PDF, so training a vision model on a folder of JPEGs meant
 * zipping them first. This takes the files as they are.
 *
 * They are written to a staging directory and handed to the same
 * `importImagesFromDirectories` the other two paths use, so dimensions,
 * dedupe and database rows are produced identically.
 */
export async function POST(request, { params }) {
  let stagingDir = null;

  try {
    const { projectId } = params;
    const formData = await request.formData();
    const files = formData.getAll('files').filter(Boolean);

    if (files.length === 0) {
      return NextResponse.json({ error: 'No image files were provided' }, { status: 400 });
    }

    const rejected = files.filter(f => !IMAGE_EXTENSIONS.includes(path.extname(f.name || '').toLowerCase()));
    if (rejected.length > 0) {
      return NextResponse.json(
        {
          error: `Unsupported image format: ${rejected.map(f => f.name).join(', ')}. Supported: ${IMAGE_EXTENSIONS.join(', ')}`
        },
        { status: 400 }
      );
    }

    const projectPath = await getProjectPath(projectId);
    const tempDir = path.join(projectPath, 'temp');
    await fs.mkdir(tempDir, { recursive: true });

    stagingDir = path.join(tempDir, `image_upload_${Date.now()}`);
    await fs.mkdir(stagingDir, { recursive: true });

    for (const file of files) {
      // basename only - a name is attacker-controlled and must not be able to
      // climb out of the staging directory.
      const safeName = path.basename(file.name);
      const buffer = Buffer.from(await file.arrayBuffer());
      await fs.writeFile(path.join(stagingDir, safeName), buffer);
    }

    const importResult = await importImagesFromDirectories(projectId, [stagingDir]);

    return NextResponse.json({
      success: true,
      count: importResult.count,
      images: importResult.images
    });
  } catch (error) {
    console.error('Failed to import images:', String(error));
    return NextResponse.json({ error: error.message || 'Failed to import images' }, { status: 500 });
  } finally {
    // The importer copies what it keeps, so staging is always disposable.
    if (stagingDir) {
      await fs.rm(stagingDir, { recursive: true, force: true }).catch(() => {});
    }
  }
}
