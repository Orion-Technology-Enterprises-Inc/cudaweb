'use client';

/**
 * Top-level dashboard (no project selected).
 *
 * Renders the same real, measured dashboard as the project-scoped one with no
 * projectId, so corpus figures cover all projects instead of one. Both used to
 * import the same mockData module; there is now a single implementation and no
 * mock.
 */

import ProjectDashboard from '@/app/projects/[projectId]/dashboard/page';

export default function DashboardPage() {
  return <ProjectDashboard params={{ projectId: undefined }} />;
}
