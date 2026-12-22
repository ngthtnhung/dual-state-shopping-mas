import React from "react";
import { Button } from "./ui/Button";

interface ErrorBoundaryState {
  hasError: boolean;
  errorMessage: string;
}

export class ErrorBoundary extends React.Component<
  { children: React.ReactNode },
  ErrorBoundaryState
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false, errorMessage: "" };
  }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return {
      hasError: true,
      errorMessage: error?.message || "Unexpected rendering error",
    };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo): void {
    console.error("Application ErrorBoundary caught:", error, info.componentStack);
  }

  render(): React.ReactNode {
    if (this.state.hasError) {
      const isVi =
        typeof document !== "undefined" &&
        document.documentElement.lang.toLowerCase().startsWith("vi");
      return (
        <div className="error-boundary-shell" role="alert">
          <div className="error-boundary-card">
            <h1 className="error-boundary-title">
              {isVi ? "Đã xảy ra lỗi hiển thị" : "Something went wrong"}
            </h1>
            <p className="error-boundary-copy">
              {isVi
                ? "Ứng dụng gặp lỗi không mong muốn khi hiển thị giao diện."
                : "An unexpected error occurred while rendering the interface."}
            </p>
            {this.state.errorMessage && (
              <p className="error-boundary-detail">{this.state.errorMessage}</p>
            )}
            <Button
              type="button"
              variant="primary"
              size="md"
              onClick={() => window.location.reload()}
            >
              {isVi ? "Tải lại trang" : "Reload Page"}
            </Button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}
