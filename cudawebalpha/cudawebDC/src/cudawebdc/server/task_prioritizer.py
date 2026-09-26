"""
cudawebdc.server.task_prioritizer

Ordering within the task pool: priority class first, then fairness across
API keys so one runaway agent loop cannot starve the other nineteen seats,
then arrival order. Background training work yields within one token step.

Design reference: ../07 section 4
"""
