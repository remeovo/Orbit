FROM python:3.12-alpine
COPY csv_report.py /opt/orbit/csv_report.py
USER 65534:65534
ENTRYPOINT ["python", "-I", "/opt/orbit/csv_report.py"]
