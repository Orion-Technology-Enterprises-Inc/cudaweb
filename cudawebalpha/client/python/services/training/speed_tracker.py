"""
Speed tracking for training progress and ETA calculation.
"""

import time


class SpeedTracker:
    """Track training speed and calculate ETA."""
    
    def __init__(self):
        self.start_time = time.time()
        self.step_times = []
        self.step_samples = []
    
    def update(self, current_step, samples_in_step):
        """Update with new step info."""
        self.step_times.append(time.time())
        self.step_samples.append(samples_in_step)
        
        # Keep only last 10 steps for moving average
        if len(self.step_times) > 10:
            self.step_times.pop(0)
            self.step_samples.pop(0)
    
    def get_speed(self):
        """Get samples per second."""
        if len(self.step_times) < 2:
            return 0
        
        time_span = self.step_times[-1] - self.step_times[0]
        if time_span == 0:
            return 0
        
        total_samples = sum(self.step_samples)
        return total_samples / time_span
    
    def get_eta(self, current_step, total_steps):
        """Get estimated time remaining."""
        if current_step == 0:
            return "calculating..."
        
        elapsed = time.time() - self.start_time
        steps_per_sec = current_step / elapsed if elapsed > 0 else 0
        
        if steps_per_sec == 0:
            return "calculating..."
        
        remaining_steps = total_steps - current_step
        eta_seconds = remaining_steps / steps_per_sec
        
        # Format nicely
        if eta_seconds < 60:
            return f"{int(eta_seconds)}s"
        elif eta_seconds < 3600:
            minutes = int(eta_seconds / 60)
            seconds = int(eta_seconds % 60)
            return f"{minutes}m {seconds}s"
        else:
            hours = int(eta_seconds / 3600)
            minutes = int((eta_seconds % 3600) / 60)
            return f"{hours}h {minutes}m"
