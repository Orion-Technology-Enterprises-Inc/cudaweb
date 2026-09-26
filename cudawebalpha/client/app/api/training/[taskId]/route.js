import { NextResponse } from 'next/server';
import { db } from "@/lib/db/index";

/**
 * Sanitize data for storage - validates and converts to JSON string
 */
const sanitizeForStorage = (data) => {
  try {
    if (typeof data === "string") {
      // Validate JSON string
      JSON.parse(data);
      return data;
    } else if (typeof data === "object" && data !== null) {
      // Convert to JSON and validate
      const jsonStr = JSON.stringify(data);
      JSON.parse(jsonStr); // Validate it's valid JSON
      return jsonStr;
    }
    return String(data);
  } catch (e) {
    console.error("Failed to sanitize data for storage:", e);
    console.error("Data that failed sanitization:", typeof data === "string" ? data.substring(0, 500) : String(data).substring(0, 500));
    // ⚠️ CRITICAL: Don't return empty object - this wipes the note!
    // Instead, try to preserve what we can
    if (typeof data === "string" && data.trim().length > 0) {
      // If it's a non-empty string, try to return it as-is (might be valid JSON we just can't parse)
      // This prevents wiping existing note data
      console.warn("Returning original string data despite parse error to preserve content");
      return data;
    }
    // Only return empty object if data is truly empty/invalid
    console.warn("Returning empty object as last resort - this may wipe existing data");
    return "{}";
  }
};

/**
 * Get training task by ID
 */
export async function GET(request, { params }) {
  try {
    const { taskId } = params;

    const task = await db.task.findUnique({
      where: { id: taskId },
    });

    if (!task) {
      return NextResponse.json(
        { success: false, error: "Task not found" },
        { status: 404 }
      );
    }

    // #region agent log
    // Safely parse detail JSON, handling potential corruption
    let detail = {};
    try {
      if (task.detail) {
        if (typeof task.detail === "string") {
          if (
            task.detail.trim() &&
            task.detail !== "null" &&
            task.detail !== "{}"
          ) {
            detail = JSON.parse(task.detail);
          }
        } else if (typeof task.detail === "object") {
          detail = task.detail;
        }
      }
    } catch (parseError) {
      console.warn(
        `Failed to parse detail JSON for task ${taskId}:`,
        parseError.message
      );
      detail = {};
    }

    // #endregion

    return NextResponse.json({
      success: true,
      task,
    });
  } catch (error) {
    console.error("Failed to get training task:", error);
    return NextResponse.json(
      { success: false, error: error.message || "Failed to get training task" },
      { status: 500 }
    );
  }
}

/**
 * Pause, resume, or update training task
 * Body: { action: 'pause' | 'resume' } OR { detail: {...} } to update progress
 */
export async function PATCH(request, { params }) {
  try {
    const { taskId } = params;
    console.log("PATCH request received for task:", taskId);
    const body = await request.json();
    const {
      action,
      detail,
      completedCount,
      totalCount,
      status,
      note,
      endTime,
    } = body;
    console.log("PATCH request body:", {
      action,
      detail,
      completedCount,
      totalCount,
      status,
      note,
      endTime,
    });

    // Check if task exists
    const existingTask = await db.task.findUnique({
      where: { id: taskId },
    });

    if (!existingTask) {
      return NextResponse.json(
        { success: false, error: "Task not found" },
        { status: 404 }
      );
    }

    // Handle action-based updates (pause/resume)
    if (action && ["pause", "resume"].includes(action)) {
      const newStatus = action === "pause" ? 4 : 0; // 4 = paused, 0 = processing
      const task = await db.task.update({
        where: { id: taskId },
        data: {
          status: newStatus,
          ...(action === "resume" ? { endTime: null } : {}), // Clear endTime on resume
        },
      });

      return NextResponse.json({
        success: true,
        task,
        message: `Training ${action}d successfully`,
      });
    }

    // Handle progress updates (detail, completedCount, totalCount, status, note, endTime)
    if (
      detail !== undefined ||
      completedCount !== undefined ||
      totalCount !== undefined ||
      status !== undefined ||
      note !== undefined ||
      endTime !== undefined
    ) {
      const updateData = {};

      if (detail !== undefined) {
        // Merge detail instead of replacing (like database_manager.py does)
        // Read existing detail from database
        let existingDetail = {};
        try {
          const existingTaskDetail = await db.task.findUnique({
            where: { id: taskId },
            select: { detail: true },
          });

          if (existingTaskDetail && existingTaskDetail.detail) {
            try {
              if (
                typeof existingTaskDetail.detail === "string" &&
                existingTaskDetail.detail.trim() &&
                existingTaskDetail.detail !== "null"
              ) {
                existingDetail = JSON.parse(existingTaskDetail.detail);
              } else if (typeof existingTaskDetail.detail === "object") {
                existingDetail = existingTaskDetail.detail;
              }
            } catch (e) {
              // If parse fails, use empty dict
              console.warn(
                `[API PATCH] Failed to parse existing detail for task ${taskId}:`,
                e.message
              );
            }
          }
        } catch (e) {
          console.warn(
            `[API PATCH] Failed to read existing detail for task ${taskId}:`,
            e.message
          );
        }

        // Parse new detail
        let newDetail = {};
        if (typeof detail === "string") {
          try {
            newDetail = JSON.parse(detail);
          } catch (e) {
            console.warn(
              `[API PATCH] Failed to parse new detail for task ${taskId}:`,
              e.message
            );
            newDetail = {};
          }
        } else if (typeof detail === "object" && detail !== null) {
          newDetail = detail;
        }

        // Merge: existing detail + new detail (new overwrites existing)
        const mergedDetail = { ...existingDetail, ...newDetail };

        // Sanitize merged detail before saving
        updateData.detail = sanitizeForStorage(mergedDetail);
      }

      if (completedCount !== undefined) {
        updateData.completedCount = completedCount;
      }

      if (totalCount !== undefined) {
        updateData.totalCount = totalCount;
      }

      if (status !== undefined) {
        updateData.status = status;
      }

      if (note !== undefined) {
        // Sanitize note before saving
        updateData.note = sanitizeForStorage(note);
      }

      if (endTime !== undefined) {
        // endTime can be a string (ISO format) or Date object
        updateData.endTime =
          typeof endTime === "string" ? new Date(endTime) : endTime;
      }

      const task = await db.task.update({
        where: { id: taskId },
        data: updateData,
      });

      return NextResponse.json({
        success: true,
        task,
        message: "Training progress updated successfully",
      });
    }

    return NextResponse.json(
      {
        success: false,
        error:
          "Invalid request. Must provide action, detail, completedCount, or totalCount",
      },
      { status: 400 }
    );
  } catch (error) {
    console.error(`Failed to update training task:`, error);
    return NextResponse.json(
      {
        success: false,
        error: error.message || "Failed to update training task",
      },
      { status: 500 }
    );
  }
}

/**
 * Cancel or delete training task
 * Note: The actual process cancellation is handled by Electron IPC in the frontend.
 *
 * Query params:
 * - action: 'cancel' (default) or 'delete'
 *   - 'cancel': Updates task status to cancelled (status 3)
 *   - 'delete': Permanently deletes the task from database
 */
export async function DELETE(request, { params }) {
  const { taskId } = params;
  const { searchParams } = new URL(request.url);
  const action = searchParams.get("action") || "cancel"; // 'cancel' or 'delete'

  try {
    // Check if task exists
    const existingTask = await db.task.findUnique({
      where: { id: taskId },
    });

    if (!existingTask) {
      return NextResponse.json(
        { success: false, error: "Task not found" },
        { status: 404 }
      );
    }

    if (action === "delete") {
      // Permanently delete the task
      await db.task.delete({
        where: { id: taskId },
      });

      return NextResponse.json({
        success: true,
        message: "Training task deleted successfully",
      });
    } else {
      // Update task status to cancelled (default behavior)
      const task = await db.task.update({
        where: { id: taskId },
        data: {
          status: 3, // Cancelled
          endTime: new Date(),
        },
      });

      return NextResponse.json({
        success: true,
        task,
        message: "Training cancelled successfully",
      });
    }
  } catch (error) {
    console.error(`Failed to ${action} training task:`, error);
    return NextResponse.json(
      {
        success: false,
        error: error.message || `Failed to ${action} training task`,
      },
      { status: 500 }
    );
  }
}
