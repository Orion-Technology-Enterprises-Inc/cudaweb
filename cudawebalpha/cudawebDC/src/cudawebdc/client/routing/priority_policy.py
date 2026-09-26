"""
cudawebdc.client.routing.priority_policy

Workload priority classes and how they bid for capacity.

interactive (chat, coding assistants) > batch (dataset generation) >
background (fine-tuning). Background work yields to interactive within one
token step, which is what lets a cluster train overnight without ever making
someone's editor feel slow during the day.

There is no economic model between peers - every node belongs to the same
customer - so this replaces the spending policy a public swarm would need.

Design reference: ../07 section 4
"""
