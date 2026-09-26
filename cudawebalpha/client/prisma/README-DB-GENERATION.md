# Database Template Generation

## Overview

The `generate-template.js` script creates an empty database template (`template.sqlite`) that is bundled with the application and used as the initial database when users first launch the app.

## The Problem

Prisma may create the database file in different locations:
- **Expected:** `empty.db.sqlite` (from DATABASE_URL environment variable)
- **Actual:** `db.sqlite` (from schema default: `url = "file:./db.sqlite"`)

This mismatch can cause build failures.

## The Solution

### 1. Pre-Build Test

**Always test database generation before building:**

```bash
# Test database generation
pnpm db:test-generation
```

This test:
- ✅ Creates a test database in an isolated directory
- ✅ Verifies which file Prisma actually creates
- ✅ Tests file copying (simulating template generation)
- ✅ Cleans up after itself
- ✅ Provides clear error messages if something fails

### 2. Safe Template Generation

**Use the safe command that tests first:**

```bash
# Test then generate (recommended)
pnpm db:template-safe

# Or test separately
pnpm db:test-generation && pnpm db:template
```

### 3. Robust File Detection

The `generate-template.js` script now:
- ✅ Checks for `empty.db.sqlite` (expected location)
- ✅ Falls back to `db.sqlite` (schema default)
- ✅ Searches for any `.sqlite` files if neither found
- ✅ Provides detailed error messages with file listings
- ✅ Handles both cases gracefully

## Integration in Builds

### Automatic Testing

All build scripts now include the test:

**Windows Builds:**
```batch
REM Test first
pnpm db:test-generation
REM Then generate
pnpm db:template
```

**Docker Builds:**
```dockerfile
# Test database generation before actual generation
RUN node prisma/test-db-generation.js || exit 1
RUN pnpm db:template
```

### Manual Testing

Before running any build, you can test manually:

```bash
# Test database generation
node prisma/test-db-generation.js

# If test passes, proceed with build
# If test fails, fix the issue first
```

## Troubleshooting

### Test Fails: "No database file was created"

**Possible causes:**
1. Prisma CLI not installed: `npm install -g prisma`
2. Schema file missing: Check `prisma/schema.prisma` exists
3. File permissions: Check write permissions in `prisma/` directory
4. DATABASE_URL not being respected: Check Prisma version

**Fix:**
```bash
# Reinstall Prisma
npm install -g prisma@latest

# Verify schema
cat prisma/schema.prisma

# Check permissions
ls -la prisma/
```

### Test Shows Warning: "Using schema default file"

**Meaning:**
Prisma created `db.sqlite` instead of `empty.db.sqlite`. This is OK - the script handles it.

**Why it happens:**
- Prisma may prioritize schema default over DATABASE_URL in some cases
- This is a known Prisma behavior

**Action:**
- ✅ No action needed - script handles this automatically
- The template will still be generated correctly

### Build Fails: "Database file not found"

**This should not happen if test passed**, but if it does:

1. Check that test actually passed:
   ```bash
   pnpm db:test-generation
   ```

2. Verify the script can find files:
   ```bash
   ls -la prisma/*.sqlite
   ```

3. Check DATABASE_URL is set correctly:
   ```bash
   echo $DATABASE_URL  # Linux/Mac
   echo %DATABASE_URL%  # Windows
   ```

## Best Practices

1. **Always test before building:**
   ```bash
   pnpm db:test-generation
   ```

2. **Use the safe command:**
   ```bash
   pnpm db:template-safe
   ```

3. **Check test output:**
   - Look for "✅ Database generation test PASSED"
   - If you see warnings, understand what they mean
   - Don't proceed if test fails

4. **In CI/CD:**
   - Always run test before template generation
   - Fail the build if test fails
   - This catches issues early

## Technical Details

### How Prisma Chooses Database Path

Prisma uses the following priority:
1. `DATABASE_URL` environment variable (highest priority)
2. `.env` file `DATABASE_URL`
3. Schema `url` field (lowest priority)

However, in some cases, Prisma may still use the schema default even when DATABASE_URL is set.

### Why We Check Multiple Locations

The script checks multiple locations because:
- Prisma behavior can vary by version
- Environment variable handling differs by platform
- Schema defaults may override in some cases

### File Locations Checked

1. `prisma/empty.db.sqlite` - Expected (from DATABASE_URL)
2. `prisma/db.sqlite` - Schema default
3. Any `.sqlite` file in `prisma/` - Fallback

---

*Last Updated: Based on current implementation*
