"""
cudawebdc.utils.logging

Structured logging with a hard rule: no prompts, no completions, no
dataset content, ever, unless an admin explicitly enables content
logging - which is time-limited and raises a persistent console banner.

Design reference: ../09 section 6, ../11 section 4
"""
