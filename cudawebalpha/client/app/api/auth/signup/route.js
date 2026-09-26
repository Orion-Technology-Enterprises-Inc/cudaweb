import { NextResponse } from 'next/server';

// Generate a fake token (simple base64 encoded string)
function generateFakeToken(email) {
  const payload = {
    sub: '1',
    email: email,
    iat: Math.floor(Date.now() / 1000),
    exp: Math.floor(Date.now() / 1000) + 86400 * 30 // 30 days
  };
  // Simple fake token - just base64 encode a JSON string
  return Buffer.from(JSON.stringify(payload)).toString('base64');
}

export async function POST(request) {
  try {
    const { name, email, password, role = 'user' } = await request.json();

    // Accept any signup - minimal validation
    if (!name || !email || !password) {
      return NextResponse.json(
        { message: 'Name, email, and password are required' },
        { status: 400 }
      );
    }

    // Generate fake token and user data
    const fakeToken = generateFakeToken(email);
    const userData = {
      id: 1,
      name: name || email.split('@')[0] || 'User',
      email: email,
      role: role
    };

    return NextResponse.json({
      token: fakeToken,
      user: userData
    });
  } catch (error) {
    console.error('Signup error:', error);
    return NextResponse.json(
      { message: 'Internal server error' },
      { status: 500 }
    );
  }
}
