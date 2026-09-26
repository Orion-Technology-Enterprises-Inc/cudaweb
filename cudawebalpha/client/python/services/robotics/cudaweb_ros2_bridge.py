#!/usr/bin/env python3
"""
cudaweb ROS 2 bridge - optional, for robots running ROS 2 (Humble / Jazzy).

Talks only to the cudaweb robot agent on this device (cudaweb_robot_agent.py,
http://127.0.0.1:8765), so it needs no host address or token of its own.

Topics (std_msgs/String)
  subscribes  /cudaweb/prompt     text in -> answer from the cudaweb host's model
  publishes   /cudaweb/response   the answer
  publishes   /cudaweb/command    JSON of each "message"/"custom" command sent
                                  from the Robotics tab; acknowledged back to the
                                  host as published

Parameters
  agent_url  (default http://127.0.0.1:8765)
  model      (default "" = the first model the host serves)
  max_tokens (default 256)

Run (after sourcing ROS 2 and with the agent running):
  source /opt/ros/humble/setup.bash
  python3 cudaweb_ros2_bridge.py
  ros2 topic pub --once /cudaweb/prompt std_msgs/String "{data: 'What do you see?'}"
  ros2 topic echo /cudaweb/response
"""

import json
import threading
import urllib.request

import rclpy
from rclpy.node import Node
from std_msgs.msg import String


def call(url, body=None, timeout=600):
    data = None if body is None else json.dumps(body).encode("utf-8")
    req = urllib.request.Request(url, data=data, method="POST" if data else "GET")
    req.add_header("Content-Type", "application/json")
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return json.loads(resp.read().decode("utf-8") or "{}")


class CudawebBridge(Node):
    def __init__(self):
        super().__init__("cudaweb_bridge")
        self.agent = self.declare_parameter("agent_url", "http://127.0.0.1:8765").value.rstrip("/")
        self.model = self.declare_parameter("model", "").value
        self.max_tokens = int(self.declare_parameter("max_tokens", 256).value)
        self.response_pub = self.create_publisher(String, "/cudaweb/response", 10)
        self.command_pub = self.create_publisher(String, "/cudaweb/command", 10)
        self.create_subscription(String, "/cudaweb/prompt", self.on_prompt, 10)
        threading.Thread(target=self.poll_commands, daemon=True).start()
        self.get_logger().info("cudaweb bridge using agent %s" % self.agent)

    def on_prompt(self, msg):
        # Off the executor thread: a generation can take many seconds.
        threading.Thread(target=self.answer, args=(msg.data,), daemon=True).start()

    def answer(self, prompt):
        try:
            model = self.model
            if not model:
                models = call(self.agent + "/v1/models", timeout=15).get("data") or []
                if not models:
                    raise RuntimeError("the cudaweb host has no model loaded")
                model = models[0]["id"]
            reply = call(self.agent + "/v1/chat/completions", {
                "model": model, "stream": False, "max_tokens": self.max_tokens,
                "messages": [{"role": "user", "content": prompt}]})
            text = reply["choices"][0]["message"]["content"]
        except Exception as err:  # noqa: BLE001 - published so the robot sees why
            text = "[cudaweb error] %s" % err
            self.get_logger().warning(text)
        self.response_pub.publish(String(data=text))

    def poll_commands(self):
        while rclpy.ok():
            try:
                commands = call(self.agent + "/commands?wait=25", timeout=35).get("commands") or []
            except Exception as err:  # noqa: BLE001
                self.get_logger().warning("agent not answering: %s" % err)
                threading.Event().wait(5)
                continue
            for command in commands:
                self.command_pub.publish(String(data=json.dumps(command)))
                try:
                    call(self.agent + "/commands/%s/result" % command["id"],
                         {"ok": True, "result": {"publishedTo": "/cudaweb/command"}}, timeout=20)
                except Exception as err:  # noqa: BLE001
                    self.get_logger().warning("could not acknowledge %s: %s" % (command["id"], err))


def main():
    rclpy.init()
    node = CudawebBridge()
    try:
        rclpy.spin(node)
    finally:
        node.destroy_node()
        rclpy.shutdown()


if __name__ == "__main__":
    main()
