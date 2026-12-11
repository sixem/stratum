// Catches render errors below it, logs them, and shows a fallback instead of a blank window.
import { Component, type ErrorInfo, type ReactNode } from "react";
import { describeError, reportFrontendError } from "@/lib/errorReporting";

type ErrorBoundaryProps = {
  // Names the area in the log, such as "gallery".
  name: string;
  children: ReactNode;
  // `componentStack` names the components above the failure, for copied crash details.
  fallback: (error: Error, reset: () => void, componentStack: string) => ReactNode;
  onError?: (error: Error) => void;
  // A new value clears a caught error, such as when an overlay opens again.
  resetKey?: unknown;
};

type ErrorBoundaryState = { error: Error | null; componentStack: string };

export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = { error: null, componentStack: "" };

  static getDerivedStateFromError(error: unknown): Partial<ErrorBoundaryState> {
    return { error: error instanceof Error ? error : new Error(String(error)) };
  }

  componentDidCatch(error: unknown, info: ErrorInfo) {
    reportFrontendError(`${this.props.name} crashed`, `${describeError(error)}${info.componentStack ?? ""}`);
    this.setState({ componentStack: info.componentStack ?? "" });
    if (this.state.error) this.props.onError?.(this.state.error);
  }

  componentDidUpdate(previous: ErrorBoundaryProps) {
    if (this.state.error && previous.resetKey !== this.props.resetKey) this.reset();
  }

  reset = () => this.setState({ error: null, componentStack: "" });

  render() {
    const { error, componentStack } = this.state;
    return error ? this.props.fallback(error, this.reset, componentStack) : this.props.children;
  }
}
