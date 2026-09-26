import { NextResponse } from "next/server";
import { createProject } from "@/lib/db/projects";
import { db } from "@/lib/db/index";

/**
 * Get or create a default project for local-only training
 */
async function getOrCreateDefaultProject() {
  const defaultProjectName = "Local Training";

  // Try to find existing default project
  let project = await db.projects.findFirst({
    where: { name: defaultProjectName },
  });

  // If not found, create it
  if (!project) {
    project = await createProject({
      name: defaultProjectName,
      description: "Default project for training with local dataset files",
    });
  }

  return project;
}

/**
 * Create training task and start training
 */
export async function POST(request) {
  try {
    const data = await request.json();
    let {
      projectId,
      modelInfo,
      datasetIds,
      localDatasetFiles,
      fieldMappings,
      trainingConfig,
      trainingBackend,
      taskName,
    } = data;

    // Validate required fields
    if (!projectId) {
      // Try to derive projectId from datasets if not provided
      if (datasetIds && datasetIds.length > 0) {
        // Fetch the first dataset to get its projectId
        const firstDataset = await db.datasets.findUnique({
          where: { id: datasetIds[0] },
          select: { projectId: true },
        });

        if (firstDataset) {
          projectId = firstDataset.projectId;
        }
      }

      // If still no projectId but we have local dataset files, use default project
      if (!projectId && localDatasetFiles && localDatasetFiles.length > 0) {
        const defaultProject = await getOrCreateDefaultProject();
        projectId = defaultProject.id;
      }

      // If still no projectId, return error
      if (!projectId) {
        return NextResponse.json(
          {
            success: false,
            error:
              "Project ID is required. Please select at least one project, dataset, or local file.",
          },
          { status: 400 }
        );
      }
    }

    // Verify project exists
    const project = await db.projects.findUnique({
      where: { id: projectId },
    });

    if (!project) {
      return NextResponse.json(
        { success: false, error: "Project not found" },
        { status: 404 }
      );
    }

    if (!modelInfo) {
      return NextResponse.json(
        { success: false, error: "Model info is required" },
        { status: 400 }
      );
    }

    if (
      (!datasetIds || datasetIds.length === 0) &&
      (!localDatasetFiles || localDatasetFiles.length === 0)
    ) {
      return NextResponse.json(
        {
          success: false,
          error:
            "At least one dataset (from database or local file) is required",
        },
        { status: 400 }
      );
    }

    // Type safety: Validate and sanitize data before storing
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
        return "{}"; // Return empty JSON object as fallback
      }
    };

    // Sanitize modelInfo
    let sanitizedModelInfo;
    try {
      if (typeof modelInfo === "string") {
        // Validate it's valid JSON
        JSON.parse(modelInfo);
        sanitizedModelInfo = modelInfo;
      } else {
        sanitizedModelInfo = JSON.stringify(modelInfo);
      }
    } catch (e) {
      console.error("Invalid modelInfo, using empty object:", e);
      sanitizedModelInfo = "{}";
    }

    // Sanitize note data
    const noteData = {
      datasetIds: Array.isArray(datasetIds) ? datasetIds : [],
      localDatasetFiles: Array.isArray(localDatasetFiles)
        ? localDatasetFiles
        : [],
      fieldMappings:
        fieldMappings && typeof fieldMappings === "object" ? fieldMappings : {},
      trainingConfig: trainingConfig || {
        epochs: 1,
        batchSize: 32,
        learningRate: 0.00002,
        validationSplit: 0.2,
      },
      trainingBackend:
        trainingBackend === "localhf" || trainingBackend === "pytorch"
          ? trainingBackend
          : "pytorch",
      taskName: typeof taskName === "string" ? taskName : "Model Training",
    };

    // Ensure all numbers in trainingConfig are valid
    if (noteData.trainingConfig.epochs) {
      noteData.trainingConfig.epochs = Math.max(
        1,
        Math.min(100, parseInt(noteData.trainingConfig.epochs) || 1)
      );
    }
    if (noteData.trainingConfig.batchSize) {
      noteData.trainingConfig.batchSize = Math.max(
        1,
        Math.min(1024, parseInt(noteData.trainingConfig.batchSize) || 32)
      );
    }
    if (noteData.trainingConfig.learningRate) {
      noteData.trainingConfig.learningRate =
        parseFloat(noteData.trainingConfig.learningRate) || 0.00002;
    }
    if (noteData.trainingConfig.validationSplit) {
      noteData.trainingConfig.validationSplit = Math.max(
        0,
        Math.min(1, parseFloat(noteData.trainingConfig.validationSplit) || 0.2)
      );
    }

    const sanitizedNote = sanitizeForStorage(noteData);

    // #region agent log
    const trainingTaskData = {
      projectId,
      taskType: "model-training",
      status: 0, // Processing
      modelInfo: sanitizedModelInfo,
      language: "zh-CN",
      detail: "",
      totalCount: Math.max(
        1,
        Math.min(1000, parseInt(trainingConfig?.epochs) || 1)
      ),
      completedCount: 0,
      note: sanitizedNote,
    };
    // #endregion
    // Create training task
    const task = await db.task.create({
      data: trainingTaskData,
    });

    // Note: Training is processed by the Python worker service
    // The worker polls the database for tasks with taskType='model-training' and status=0
    // If Electron is available, the frontend can also use IPC for real-time updates
    // This API creates the task in the database, and the worker will pick it up

    return NextResponse.json({
      success: true,
      task,
      message: "Training started successfully",
    });
  } catch (error) {
    // #region agent log
    // #endregion
    console.error("Failed to create training task:", error);
    return NextResponse.json(
      {
        success: false,
        error: error.message || "Failed to create training task",
      },
      { status: 500 }
    );
  }
}

/**
 * Get training jobs
 */
export async function GET(request) {
  try {
    const { searchParams } = new URL(request.url);
    const projectId = searchParams.get("projectId");

    const status = searchParams.get("status");

    const where = {
      taskType: "model-training",
    };

    if (projectId) {
      where.projectId = projectId;
    }

    if (status !== null && status !== undefined) {
      where.status = parseInt(status);
    }

    const tasks = await db.task.findMany({ where });

    return NextResponse.json({
      success: true,
      tasks,
    });
  } catch (error) {
    console.error("Failed to get training jobs:", error);
    return NextResponse.json(
      {
        success: false,
        error: error.message || "Failed to get training jobs",
      },
      { status: 500 }
    );
  }
}
