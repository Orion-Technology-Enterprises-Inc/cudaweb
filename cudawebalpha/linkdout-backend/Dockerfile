FROM python:3.11-slim

WORKDIR /app
COPY . .

# No pip install: the service imports only the standard library.
EXPOSE 8100
VOLUME ["/data"]
CMD ["python", "main.py", "--host", "0.0.0.0", "--port", "8100", "--db", "/data/linkdout.db"]
