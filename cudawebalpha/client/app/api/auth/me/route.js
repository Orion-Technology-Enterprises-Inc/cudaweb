import { NextResponse } from 'next/server';

export const dynamic = 'force-dynamic';

export async function GET(request) {
  try {
    const authHeader = request.headers.get('authorization');

    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      return NextResponse.json(
        { message: 'Unauthorized' },
        { status: 401 }
      );
    }

    const token = authHeader.substring(7);

    // Try to decode the fake token
    try {
      const decoded = JSON.parse(Buffer.from(token, 'base64').toString());
      const email = decoded.email || 'user@example.com';
      
      // Return fake user data
      return NextResponse.json({
        id: 1,
        name: email.split('@')[0] || 'User',
        email: email,
        username: email.split('@')[0] || 'User'
      });
    } catch (error) {
      // If token is invalid, return unauthorized
      return NextResponse.json(
        { message: 'Unauthorized' },
        { status: 401 }
      );
    }
  } catch (error) {
    console.error('Auth check error:', error);
    return NextResponse.json(
      { message: 'Internal server error' },
      { status: 500 }
    );
  }
}









