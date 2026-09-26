import { API_BASE_URL } from '@/lib/config';
import { NextResponse } from 'next/server';

// Mark this route as dynamic
export const dynamic = 'force-dynamic';

export async function GET(request, { params }) {
  try {
    const { fileId } = params;
    const token = request.headers.get('authorization')?.replace('Bearer ', '') || 
                  request.cookies?.get('auth_token')?.value;

    if (!token) {
      return NextResponse.json(
        { message: 'Authentication required' },
        { status: 401 }
      );
    }

    // Call backend API
    const response = await fetch(`${API_BASE_URL}/files/${fileId}`, {
      method: 'GET',
      headers: {
        'Authorization': `Bearer ${token}`
      }
    });

    if (!response.ok) {
      const error = await response.json().catch(() => ({ detail: 'Failed to download file' }));
      return NextResponse.json(
        { message: error.detail || 'Failed to download file' },
        { status: response.status }
      );
    }

    // Get the file blob
    const blob = await response.blob();
    
    // Get filename from Content-Disposition header or use fileId
    const contentDisposition = response.headers.get('Content-Disposition');
    let filename = `file-${fileId}`;
    if (contentDisposition) {
      const filenameMatch = contentDisposition.match(/filename="?(.+?)"?$/);
      if (filenameMatch) {
        filename = filenameMatch[1];
      }
    }

    // Return the file as a response
    return new NextResponse(blob, {
      headers: {
        'Content-Type': response.headers.get('Content-Type') || 'application/octet-stream',
        'Content-Disposition': `attachment; filename="${filename}"`
      }
    });
  } catch (error) {
    console.error('Download file error:', error);
    return NextResponse.json(
      { message: 'Internal server error' },
      { status: 500 }
    );
  }
}

export async function DELETE(request, { params }) {
  try {
    const { fileId } = params;
    const token = request.headers.get('authorization')?.replace('Bearer ', '') || 
                  request.cookies?.get('auth_token')?.value;

    if (!token) {
      return NextResponse.json(
        { message: 'Authentication required' },
        { status: 401 }
      );
    }

    // Call backend API
    const response = await fetch(`${API_BASE_URL}/files/${fileId}`, {
      method: 'DELETE',
      headers: {
        'Authorization': `Bearer ${token}`
      }
    });

    if (!response.ok) {
      const error = await response.json().catch(() => ({ detail: 'Failed to delete file' }));
      return NextResponse.json(
        { message: error.detail || 'Failed to delete file' },
        { status: response.status }
      );
    }

    // 204 No Content
    return new NextResponse(null, { status: 204 });
  } catch (error) {
    console.error('Delete file error:', error);
    return NextResponse.json(
      { message: 'Internal server error' },
      { status: 500 }
    );
  }
}











